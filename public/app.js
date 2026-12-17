const state = {
  students: [],
  corruptedStudents: [],
  selectedId: null,
  currentStudent: null,
  currentLedger: null,
  filesResult: { exists: false, root: '', files: [] },
  selectedFiles: new Set(),
  activeView: 'student',
  tuitionMonthFilter: 'all',
  conflictPending: false,
  detailLoadSeq: 0,
  isLoadingDetail: false,
};

const els = {
  navTabs: document.querySelectorAll('.nav-tab'),
  viewStudent: document.getElementById('view-student'),
  viewTuition: document.getElementById('view-tuition'),
  conflictBanner: document.getElementById('conflict-banner'),
  btnReloadConflict: document.getElementById('btn-reload-conflict'),
  toast: document.getElementById('toast'),
  studentCountBadge: document.getElementById('student-count-badge'),
  studentList: document.getElementById('student-list'),
  emptyStudentState: document.getElementById('empty-student-state'),
  studentDetailContent: document.getElementById('student-detail-content'),
  detailAlias: document.getElementById('detail-alias'),
  detailGradeBadge: document.getElementById('detail-grade-badge'),
  detailBalanceBadge: document.getElementById('detail-balance-badge'),
  detailSubtitle: document.getElementById('detail-subtitle'),
  filesRootLabel: document.getElementById('files-root-label'),
  materialFilesList: document.getElementById('material-files-list'),
  gapsList: document.getElementById('gaps-list'),
  roadmapTbody: document.getElementById('roadmap-tbody'),
  sessionsCountLabel: document.getElementById('sessions-count-label'),
  recentSessionsList: document.getElementById('recent-sessions-list'),
  promptAskIfNeeded: document.getElementById('prompt-ask-if-needed'),
  promptCustomInput: document.getElementById('prompt-custom-input'),
  promptPreview: document.getElementById('prompt-preview'),
  tuitionOverviewTbody: document.getElementById('tuition-overview-tbody'),
  tuitionStudentSection: document.getElementById('tuition-student-section'),
  tuitionStudentTitle: document.getElementById('tuition-student-title'),
  tuitionStudentSummary: document.getElementById('tuition-student-summary'),
  tuitionMonthFilter: document.getElementById('tuition-month-filter'),
  tuitionMonthsTbody: document.getElementById('tuition-months-tbody'),
  tuitionSessionsList: document.getElementById('tuition-sessions-list'),
  tuitionPaymentsList: document.getElementById('tuition-payments-list'),
  tuitionAdjustmentsList: document.getElementById('tuition-adjustments-list'),
};

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatMoney(amount) {
  return `${Number(amount || 0).toLocaleString('vi-VN')} đ`;
}

function formatSignedMoney(amount) {
  const num = Number(amount || 0);
  if (num === 0) return '0 đ';
  return num > 0 ? `+${formatMoney(num)}` : `−${formatMoney(Math.abs(num))}`;
}

function getTodayDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

let toastTimer = null;
function showToast(msg, isError = false) {
  els.toast.textContent = msg;
  els.toast.style.background = isError ? '#b91c1c' : '#0f172a';
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 3200);
}

function openModal(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 409) {
    state.conflictPending = true;
    els.conflictBanner.classList.remove('hidden');
    throw new Error(data.error || 'Xung đột dữ liệu (409 Conflict)');
  }
  if (!res.ok) {
    throw new Error(data.error || `Lỗi HTTP ${res.status}`);
  }
  return data;
}

function formatBalanceBadge(ledger) {
  if (!ledger) return { text: '0 đ', cls: 'badge' };
  if (ledger.balance > 0) {
    return { text: `Còn nợ ${formatMoney(ledger.balance)}`, cls: 'badge badge-danger' };
  }
  if (ledger.balance < 0) {
    const extra =
      ledger.prepaidSessionsEstimated !== null
        ? ` (~${ledger.prepaidSessionsEstimated} buổi)`
        : '';
    return { text: `Đóng trước ${formatMoney(Math.abs(ledger.balance))}${extra}`, cls: 'badge badge-info' };
  }
  return { text: 'Đã thanh toán đủ', cls: 'badge badge-success' };
}

function syncPromptButtonsState(enabled = true) {
  const hasMaterialDir = Boolean((state.currentStudent?.profile?.materialDir || '').trim());
  document.querySelectorAll('.prompt-copy-btn').forEach((btn) => {
    const needsMaterialDir = btn.dataset.mode && btn.dataset.mode !== 'analyze';
    if (!enabled) {
      btn.disabled = true;
      btn.title = '';
      return;
    }
    if (needsMaterialDir && !hasMaterialDir) {
      btn.disabled = true;
      btn.title = 'Hãy cấu hình thư mục tài liệu (materialDir) trong "Sửa hồ sơ" trước khi soạn bài.';
    } else {
      btn.disabled = false;
      btn.title = '';
    }
  });
  const previewCopyBtn = document.getElementById('btn-copy-prompt-preview');
  if (previewCopyBtn) {
    previewCopyBtn.disabled = !enabled || !state.currentStudent || state.isLoadingDetail;
  }
}

function setDetailActionsEnabled(enabled) {
  const ids = [
    'btn-quick-log-current',
    'btn-edit-profile',
    'btn-open-backups',
    'btn-add-roadmap',
    'btn-add-gap',
  ];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) el.disabled = !enabled;
  }
  syncPromptButtonsState(enabled);
}

function getReadyCurrentStudent() {
  if (state.isLoadingDetail || !state.currentStudent || state.currentStudent.meta.id !== state.selectedId) {
    showToast('Đang tải hồ sơ học sinh, vui lòng đợi xong trước khi thao tác.', true);
    return null;
  }
  return state.currentStudent;
}

async function loadStudents(preserveSelection = true) {
  const data = await api('/api/students');
  state.students = data.students || [];
  state.corruptedStudents = data.corrupted || [];
  els.studentCountBadge.textContent = String(state.students.length);

  if (!preserveSelection || !state.selectedId || !state.students.some((s) => s.id === state.selectedId)) {
    state.selectedId = state.students[0]?.id || null;
  }

  renderSidebar();
  renderTuitionOverview();

  if (state.selectedId) {
    await loadStudentDetail(state.selectedId);
  } else {
    state.detailLoadSeq += 1;
    state.isLoadingDetail = false;
    state.currentStudent = null;
    state.currentLedger = null;
    els.promptPreview.value = '';
    setDetailActionsEnabled(false);
    els.emptyStudentState.classList.remove('hidden');
    els.studentDetailContent.classList.add('hidden');
    els.tuitionStudentSection.classList.add('hidden');
  }
}

async function loadStudentDetail(id) {
  const seq = ++state.detailLoadSeq;
  state.isLoadingDetail = true;
  state.currentStudent = null;
  state.currentLedger = null;
  els.promptPreview.value = '';
  setDetailActionsEnabled(false);

  try {
    const [detailData, filesData] = await Promise.all([
      api(`/api/students/${encodeURIComponent(id)}`),
      api(`/api/students/${encodeURIComponent(id)}/files`).catch(() => ({ exists: false, root: '', files: [] })),
    ]);

    if (seq !== state.detailLoadSeq || state.selectedId !== id) {
      return;
    }

    state.currentStudent = detailData.student;
    state.currentLedger = detailData.ledger;
    state.filesResult = filesData;
    state.selectedFiles = new Set();
    state.conflictPending = false;
    state.isLoadingDetail = false;
    els.conflictBanner.classList.add('hidden');
    els.promptPreview.value = '';
    setDetailActionsEnabled(true);

    renderStudentDetail();
    renderTuitionDetail();
  } catch (err) {
    if (seq !== state.detailLoadSeq || state.selectedId !== id) {
      return;
    }
    state.isLoadingDetail = false;
    state.currentStudent = null;
    state.currentLedger = null;
    els.promptPreview.value = '';
    setDetailActionsEnabled(false);
    showToast(err.message, true);
  }
}

function renderSidebar() {
  if (state.students.length === 0 && state.corruptedStudents.length === 0) {
    els.studentList.innerHTML = '<p class="muted">Chưa có học sinh nào.</p>';
    return;
  }

  const validHtml = state.students
    .map((s) => {
      const activeCls = s.id === state.selectedId ? 'active' : '';
      const bal = formatBalanceBadge(s.ledger);
      return `
        <button type="button" class="student-item ${activeCls}" data-student-id="${escapeHtml(s.id)}">
          <div class="student-item-title">
            <span>${escapeHtml(s.profile.alias)}</span>
            <span class="badge">${escapeHtml(s.profile.grade ? `Lớp ${s.profile.grade}` : s.profile.subject)}</span>
          </div>
          <div class="student-item-meta">
            <span>${s.openGapsCount} lỗ hổng mở · ${s.ledger.counts.totalSessions} buổi</span>
          </div>
          <div class="student-item-meta">
            <span class="${bal.cls}">${escapeHtml(bal.text)}</span>
          </div>
        </button>
      `;
    })
    .join('');

  const corruptedHtml = state.corruptedStudents
    .map(
      (c) => `
      <div class="list-card" data-corrupted-id="${escapeHtml(c.id)}">
        <div class="list-card-top">
          <div>
            <strong>${escapeHtml(c.id)}</strong>
            <span class="badge badge-danger">File JSON lỗi</span>
          </div>
          <button type="button" class="btn btn-sm btn-warning" data-recover-corrupted="${escapeHtml(c.id)}">Khôi phục backup</button>
        </div>
        <p class="muted">${escapeHtml(c.error)}</p>
      </div>
    `
    )
    .join('');

  els.studentList.innerHTML = validHtml + corruptedHtml;

  els.studentList.querySelectorAll('.student-item').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.dataset.studentId !== state.selectedId && els.promptCustomInput) {
        els.promptCustomInput.value = '';
      }
      state.selectedId = btn.dataset.studentId;
      state.tuitionMonthFilter = 'all';
      renderSidebar();
      await loadStudentDetail(state.selectedId);
    });
  });

  els.studentList.querySelectorAll('[data-recover-corrupted]').forEach((btn) => {
    btn.addEventListener('click', () => openBackupsModal(btn.dataset.recoverCorrupted, true));
  });
}

function renderStudentDetail() {
  const st = state.currentStudent;
  const ledger = state.currentLedger;
  if (!st) return;

  els.emptyStudentState.classList.add('hidden');
  els.studentDetailContent.classList.remove('hidden');

  els.detailAlias.textContent = st.profile.alias;
  els.detailGradeBadge.textContent = `${st.profile.subject || 'Toán'} ${st.profile.grade ? `Lớp ${st.profile.grade}` : ''}`.trim();
  const bal = formatBalanceBadge(ledger);
  els.detailBalanceBadge.className = bal.cls;
  els.detailBalanceBadge.textContent = bal.text;

  const parts = [
    st.profile.textbook ? `Sách: ${st.profile.textbook}` : '',
    st.profile.schedule ? `Lịch: ${st.profile.schedule}` : '',
    `Đơn giá: ${formatMoney(st.profile.defaultRate)}/buổi`,
    st.profile.goal ? `Mục tiêu: ${st.profile.goal}` : '',
  ].filter(Boolean);
  els.detailSubtitle.textContent = parts.join(' · ');

  renderMaterialFiles();
  renderGaps();
  renderRoadmap();
  renderRecentSessions();
  syncPromptButtonsState(true);
}

function renderFileGroup(title, groupFiles, emptyText) {
  const rowsHtml = groupFiles.length
    ? groupFiles
        .map((f) => {
          const checked = state.selectedFiles.has(f.relativePath) ? 'checked' : '';
          return `
            <label class="file-row">
              <input type="checkbox" class="material-checkbox" value="${escapeHtml(f.relativePath)}" ${checked}>
              <span class="file-name">${escapeHtml(f.relativePath)}</span>
              <span class="badge">${escapeHtml(f.ext.replace('.', '').toUpperCase())}</span>
            </label>
          `;
        })
        .join('')
    : `<p class="muted">${escapeHtml(emptyText)}</p>`;

  return `
    <div class="file-group">
      <div class="file-group-header">
        <span>${escapeHtml(title)}</span>
        <span class="badge">${groupFiles.length}</span>
      </div>
      ${rowsHtml}
    </div>
  `;
}

function renderMaterialFiles() {
  const { exists, root, files } = state.filesResult;
  els.filesRootLabel.textContent = root ? `Thư mục: ${root}` : 'Chưa cấu hình materialDir';

  if (!root) {
    els.materialFilesList.innerHTML = '<p class="muted">Hãy vào "Sửa hồ sơ" để cấu hình thư mục tài liệu.</p>';
    return;
  }
  if (!exists) {
    els.materialFilesList.innerHTML = `<p class="muted">Không tìm thấy thư mục "${escapeHtml(root)}".</p>`;
    return;
  }
  if (!files.length) {
    els.materialFilesList.innerHTML =
      '<p class="muted">Không có file hỗ trợ (PDF/DOCX/DOC/PPT/PPTX/JPG/PNG/WEBP) trong thư mục này.</p>';
    return;
  }

  const originalFiles = files.filter((f) => f.group !== 'authored');
  const authoredFiles = files.filter((f) => f.group === 'authored');

  els.materialFilesList.innerHTML =
    renderFileGroup('Tài liệu gốc', originalFiles, 'Chưa có tài liệu gốc ngoài Bai_Soan/.') +
    renderFileGroup('Bài đã soạn', authoredFiles, 'Chưa có bài đã soạn trong Bai_Soan/.');

  els.materialFilesList.querySelectorAll('.material-checkbox').forEach((cb) => {
    cb.addEventListener('change', () => {
      if (cb.checked) state.selectedFiles.add(cb.value);
      else state.selectedFiles.delete(cb.value);
    });
  });
}

function renderGaps() {
  const gaps = state.currentStudent?.gaps || [];
  if (gaps.length === 0) {
    els.gapsList.innerHTML = '<p class="muted">Chưa ghi nhận lỗ hổng kiến thức nào.</p>';
    return;
  }

  const sorted = [...gaps].sort((a, b) => (a.status === b.status ? 0 : a.status === 'open' ? -1 : 1));
  els.gapsList.innerHTML = sorted
    .map((g) => {
      const isOpen = g.status === 'open';
      return `
        <div class="list-card">
          <div class="list-card-top">
            <div>
              <strong>${escapeHtml(g.title)}</strong>
              <span class="badge ${isOpen ? 'badge-warning' : 'badge-success'}">${isOpen ? 'Đang mở' : 'Đã vá'}</span>
            </div>
            <div class="inline-actions">
              <button type="button" class="btn btn-sm btn-secondary" data-toggle-gap="${escapeHtml(g.id)}">
                ${isOpen ? 'Đánh dấu đã vá' : 'Mở lại'}
              </button>
              <button type="button" class="btn btn-sm btn-danger" data-delete-gap="${escapeHtml(g.id)}">Xóa</button>
            </div>
          </div>
          ${g.detail ? `<p class="muted">${escapeHtml(g.detail)}</p>` : ''}
        </div>
      `;
    })
    .join('');

  els.gapsList.querySelectorAll('[data-toggle-gap]').forEach((btn) => {
    btn.addEventListener('click', () => toggleGapStatus(btn.dataset.toggleGap));
  });
  els.gapsList.querySelectorAll('[data-delete-gap]').forEach((btn) => {
    btn.addEventListener('click', () => deleteGap(btn.dataset.deleteGap));
  });
}

function renderRoadmap() {
  const roadmap = state.currentStudent?.roadmap || [];
  if (roadmap.length === 0) {
    els.roadmapTbody.innerHTML = '<tr><td colspan="6" class="muted">Chưa có chuyên đề nào trong lộ trình.</td></tr>';
    return;
  }

  els.roadmapTbody.innerHTML = roadmap
    .map(
      (r) => `
      <tr>
        <td><strong>${escapeHtml(r.topic)}</strong></td>
        <td>${escapeHtml(r.targetExamDate || '—')}</td>
        <td><span class="badge">${escapeHtml(r.status)}</span></td>
        <td><span class="badge badge-info">${escapeHtml(r.mastery)}</span></td>
        <td>${escapeHtml(r.note || '')}</td>
        <td>
          <div class="inline-actions">
            <button type="button" class="btn btn-sm btn-secondary" data-edit-roadmap="${escapeHtml(r.id)}">Sửa</button>
            <button type="button" class="btn btn-sm btn-danger" data-delete-roadmap="${escapeHtml(r.id)}">Xóa</button>
          </div>
        </td>
      </tr>
    `
    )
    .join('');

  els.roadmapTbody.querySelectorAll('[data-edit-roadmap]').forEach((btn) => {
    btn.addEventListener('click', () => openRoadmapModal(btn.dataset.editRoadmap));
  });
  els.roadmapTbody.querySelectorAll('[data-delete-roadmap]').forEach((btn) => {
    btn.addEventListener('click', () => deleteRoadmap(btn.dataset.deleteRoadmap));
  });
}

function renderRecentSessions() {
  const sessions = [...(state.currentStudent?.sessions || [])].sort(
    (a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || '')
  );
  els.sessionsCountLabel.textContent = `${sessions.length} buổi`;

  if (sessions.length === 0) {
    els.recentSessionsList.innerHTML = '<p class="muted">Chưa có buổi học nào. Bấm "+ Quick Log buổi học" ở góc trên để ghi nhanh!</p>';
    return;
  }

  const statusLabel = { taught: 'Đã dạy', makeup: 'Dạy bù', cancelled: 'Nghỉ/Hủy' };
  els.recentSessionsList.innerHTML = sessions
    .slice(0, 10)
    .map(
      (s) => `
      <div class="list-card">
        <div class="list-card-top">
          <div>
            <strong>${escapeHtml(s.date)}</strong>
            <span class="badge ${s.status === 'cancelled' ? 'badge-danger' : 'badge-info'}">${escapeHtml(statusLabel[s.status] || s.status)}</span>
            <span class="badge">${s.billable ? formatMoney(s.rateApplied) : 'Không tính phí'}</span>
          </div>
          <div class="inline-actions">
            <button type="button" class="btn btn-sm btn-secondary" data-edit-session="${escapeHtml(s.id)}">Sửa</button>
            <button type="button" class="btn btn-sm btn-danger" data-delete-session="${escapeHtml(s.id)}">Xóa</button>
          </div>
        </div>
        ${s.quickNote ? `<p style="margin:0.35rem 0 0;"><strong>Quick note:</strong> ${escapeHtml(s.quickNote)}</p>` : ''}
        ${s.topic ? `<p class="muted"><strong>Chủ đề:</strong> ${escapeHtml(s.topic)}</p>` : ''}
        ${s.homeworkStatus ? `<p class="muted"><strong>BTVN:</strong> ${escapeHtml(s.homeworkStatus)}</p>` : ''}
        ${s.mistakes ? `<p class="muted"><strong>Lỗi sai:</strong> ${escapeHtml(s.mistakes)}</p>` : ''}
        ${s.nextPlan ? `<p class="muted"><strong>Buổi tới:</strong> ${escapeHtml(s.nextPlan)}</p>` : ''}
      </div>
    `
    )
    .join('');

  els.recentSessionsList.querySelectorAll('[data-edit-session]').forEach((btn) => {
    btn.addEventListener('click', () => openSessionModal(state.selectedId, btn.dataset.editSession));
  });
  els.recentSessionsList.querySelectorAll('[data-delete-session]').forEach((btn) => {
    btn.addEventListener('click', () => deleteSession(state.selectedId, btn.dataset.deleteSession));
  });
}

function renderTuitionOverview() {
  const activeStudents = state.students.filter((s) => s.profile.active !== false);
  if (activeStudents.length === 0) {
    els.tuitionOverviewTbody.innerHTML = '<tr><td colspan="8" class="muted">Không có học sinh đang học.</td></tr>';
    return;
  }

  els.tuitionOverviewTbody.innerHTML = activeStudents
    .map((s) => {
      const l = s.ledger;
      const bal = formatBalanceBadge(l);
      return `
        <tr>
          <td><strong>${escapeHtml(s.profile.alias)}</strong></td>
          <td>${formatMoney(s.profile.defaultRate)}</td>
          <td>${l.counts.billable} buổi</td>
          <td>${formatMoney(l.totalCharged)}</td>
          <td>${formatSignedMoney(l.totalAdjusted)}</td>
          <td>${formatMoney(l.totalPaid)}</td>
          <td><span class="${bal.cls}">${escapeHtml(bal.text)}</span></td>
          <td>
            <div class="inline-actions">
              <button type="button" class="btn btn-sm btn-secondary" data-inspect-tuition="${escapeHtml(s.id)}">Xem chi tiết</button>
              <button type="button" class="btn btn-sm btn-secondary" data-adjust-student="${escapeHtml(s.id)}">Điều chỉnh</button>
              <button type="button" class="btn btn-sm btn-primary" data-pay-student="${escapeHtml(s.id)}">+ Đóng tiền</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  els.tuitionOverviewTbody.querySelectorAll('[data-inspect-tuition]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.selectedId = btn.dataset.inspectTuition;
      state.tuitionMonthFilter = 'all';
      renderSidebar();
      await loadStudentDetail(state.selectedId);
    });
  });
  els.tuitionOverviewTbody.querySelectorAll('[data-adjust-student]').forEach((btn) => {
    btn.addEventListener('click', () => openAdjustmentModal(btn.dataset.adjustStudent));
  });
  els.tuitionOverviewTbody.querySelectorAll('[data-pay-student]').forEach((btn) => {
    btn.addEventListener('click', () => openPaymentModal(btn.dataset.payStudent));
  });
}

function renderTuitionDetail() {
  const st = state.currentStudent;
  const ledger = state.currentLedger;
  if (!st || !ledger) {
    els.tuitionStudentSection.classList.add('hidden');
    return;
  }

  els.tuitionStudentSection.classList.remove('hidden');
  els.tuitionStudentTitle.textContent = `Chi tiết học phí — ${st.profile.alias}`;
  const bal = formatBalanceBadge(ledger);
  els.tuitionStudentSummary.textContent = `Tổng phải thu: ${formatMoney(ledger.totalCharged)} · Điều chỉnh: ${formatSignedMoney(ledger.totalAdjusted)} · Tổng đã đóng: ${formatMoney(ledger.totalPaid)} · ${bal.text}`;

  if (state.tuitionMonthFilter !== 'all' && !ledger.months.some((m) => m.month === state.tuitionMonthFilter)) {
    state.tuitionMonthFilter = 'all';
  }

  const monthOptions = ['<option value="all">Tất cả các tháng</option>'];
  for (const m of [...ledger.months].reverse()) {
    monthOptions.push(`<option value="${escapeHtml(m.month)}">${escapeHtml(m.month)}</option>`);
  }
  els.tuitionMonthFilter.innerHTML = monthOptions.join('');
  els.tuitionMonthFilter.value = state.tuitionMonthFilter;

  const filteredMonths =
    state.tuitionMonthFilter === 'all'
      ? ledger.months
      : ledger.months.filter((m) => m.month === state.tuitionMonthFilter);

  if (filteredMonths.length === 0) {
    els.tuitionMonthsTbody.innerHTML = '<tr><td colspan="8" class="muted">Chưa có dữ liệu phát sinh.</td></tr>';
  } else {
    els.tuitionMonthsTbody.innerHTML = filteredMonths
      .map(
        (m) => `
        <tr>
          <td><strong>${escapeHtml(m.month)}</strong></td>
          <td>${m.taught}</td>
          <td>${m.makeup}</td>
          <td>${m.cancelled}</td>
          <td>${formatMoney(m.monthlyCharged)}</td>
          <td>${formatSignedMoney(m.monthlyAdjusted)}</td>
          <td>${formatMoney(m.monthlyPaid)}</td>
          <td><strong>${formatMoney(m.cumulativeBalance)}</strong></td>
        </tr>
      `
      )
      .join('');
  }

  const sessions = [...st.sessions]
    .filter((s) => state.tuitionMonthFilter === 'all' || s.date.startsWith(state.tuitionMonthFilter))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));

  els.tuitionSessionsList.innerHTML = sessions.length
    ? sessions
        .map(
          (s) => `
          <div class="list-card">
            <div class="list-card-top">
              <div>
                <strong>${escapeHtml(s.date)}</strong> · <span class="badge">${escapeHtml(s.status)}</span>
                · <span>${s.billable ? formatMoney(s.rateApplied) : 'Không tính phí'}</span>
              </div>
              <div class="inline-actions">
                <button type="button" class="btn btn-sm btn-secondary" data-edit-session="${escapeHtml(s.id)}">Sửa</button>
                <button type="button" class="btn btn-sm btn-danger" data-delete-session="${escapeHtml(s.id)}">Xóa</button>
              </div>
            </div>
            ${s.quickNote || s.topic ? `<p class="muted">${escapeHtml(s.topic || s.quickNote)}</p>` : ''}
          </div>
        `
        )
        .join('')
    : '<p class="muted">Không có buổi học trong bộ lọc.</p>';

  els.tuitionSessionsList.querySelectorAll('[data-edit-session]').forEach((btn) => {
    btn.addEventListener('click', () => openSessionModal(st.meta.id, btn.dataset.editSession));
  });
  els.tuitionSessionsList.querySelectorAll('[data-delete-session]').forEach((btn) => {
    btn.addEventListener('click', () => deleteSession(st.meta.id, btn.dataset.deleteSession));
  });

  const payments = [...st.payments]
    .filter((p) => state.tuitionMonthFilter === 'all' || p.date.startsWith(state.tuitionMonthFilter))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));

  els.tuitionPaymentsList.innerHTML = payments.length
    ? payments
        .map(
          (p) => `
          <div class="list-card">
            <div class="list-card-top">
              <div>
                <strong>${escapeHtml(p.date)}</strong> · <span class="badge badge-success">${formatMoney(p.amount)}</span>
                <span class="muted">${escapeHtml(p.method || '')}</span>
              </div>
              <button type="button" class="btn btn-sm btn-danger" data-delete-payment="${escapeHtml(p.id)}">Xóa</button>
            </div>
            ${p.note ? `<p class="muted">${escapeHtml(p.note)}</p>` : ''}
          </div>
        `
        )
        .join('')
    : '<p class="muted">Chưa có lịch sử đóng tiền trong bộ lọc.</p>';

  els.tuitionPaymentsList.querySelectorAll('[data-delete-payment]').forEach((btn) => {
    btn.addEventListener('click', () => deletePayment(st.meta.id, btn.dataset.deletePayment));
  });

  const adjustments = [...(st.adjustments || [])]
    .filter((a) => state.tuitionMonthFilter === 'all' || a.date.startsWith(state.tuitionMonthFilter))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));

  els.tuitionAdjustmentsList.innerHTML = adjustments.length
    ? adjustments
        .map(
          (a) => `
          <div class="list-card">
            <div class="list-card-top">
              <div>
                <strong>${escapeHtml(a.date)}</strong> · <span class="badge ${a.amount > 0 ? 'badge-danger' : 'badge-success'}">${escapeHtml(formatSignedMoney(a.amount))}</span>
                <span>${escapeHtml(a.reason)}</span>
              </div>
              <div class="inline-actions">
                <button type="button" class="btn btn-sm btn-secondary" data-edit-adjustment="${escapeHtml(a.id)}">Sửa</button>
                <button type="button" class="btn btn-sm btn-danger" data-delete-adjustment="${escapeHtml(a.id)}">Xóa</button>
              </div>
            </div>
          </div>
        `
        )
        .join('')
    : '<p class="muted">Chưa có bút toán điều chỉnh trong bộ lọc.</p>';

  els.tuitionAdjustmentsList.querySelectorAll('[data-edit-adjustment]').forEach((btn) => {
    btn.addEventListener('click', () => openAdjustmentModal(st.meta.id, btn.dataset.editAdjustment));
  });
  els.tuitionAdjustmentsList.querySelectorAll('[data-delete-adjustment]').forEach((btn) => {
    btn.addEventListener('click', () => deleteAdjustment(st.meta.id, btn.dataset.deleteAdjustment));
  });
}

function buildDocOutputLine(materialDir, docType) {
  const cleanDir = String(materialDir || '').trim().replace(/[\\/]+$/, '');
  return `- Lưu nguồn \`.md\` (và hình vẽ từ \`output-kit/fig_helpers.py\` nếu có) tại \`${cleanDir}\\Bai_Soan\\sources\\YYYY-MM-DD_${docType}_<slug>.md\` (tương đối từ thư mục cha của \`_tutor_hub\`), rồi chạy \`python output-kit/build-doc.py "<path-md>"\` để xuất cặp \`-HS.docx\` & \`-GV.docx\` chuẩn Word Equation (OMML) vào \`${cleanDir}\\Bai_Soan\\docx\\\`.`;
}

function buildPrompt(mode) {
  const st = state.currentStudent;
  if (!st) return '';

  const materialDir = (st.profile?.materialDir || '').trim().replace(/[\\/]+$/, '');
  const recentSessions = [...st.sessions]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 5);
  const openGaps = st.gaps.filter((g) => g.status === 'open');
  const pickedFiles = Array.from(state.selectedFiles);
  const customRequest = (els.promptCustomInput?.value || '').trim();
  const customBlock = customRequest
    ? ['', 'YÊU CẦU BỔ SUNG CỦA GIA SƯ:', customRequest]
    : [];
  const askIfNeeded = Boolean(els.promptAskIfNeeded?.checked);
  const askRuleBlock = askIfNeeded
    ? [
        '',
        'QUY TẮC HỎI THÊM DỮ KIỆN (KHI CẦN):',
        '- Nếu thiếu dữ kiện quan trọng có thể làm lệch nội dung hoặc độ khó (chưa có trong hồ sơ hay tài liệu đính kèm), hãy hỏi tối đa 3-5 câu ngắn gọn gộp trong 1 lượt và chờ gia sư xác nhận trước khi thực hiện.',
        '- Nếu dữ kiện đã đủ, thực hiện thẳng và không hỏi lại thông tin đã có.',
      ]
    : [];

  const apiOrigin = window.location.origin;
  const modeInstructions = {
    analyze: [
      'NHIỆM VỤ: Phân tích các Quick Log / Detailed Log gần đây để cập nhật `roadmap` và `gaps` cho học sinh.',
      '- Đọc kỹ `sessions` gần đây (đặc biệt `quickNote`, `mistakes`, `homeworkStatus`, `nextPlan`).',
      `- Ưu tiên cập nhật CHỈ \`roadmap\` và \`gaps\` qua HTTP API: \`PUT ${apiOrigin}/api/students/${st.meta.id}\` kèm \`expectedUpdatedAt: "${st.meta.updatedAt}"\` (để backend tự validate và tạo backup). Chỉ ghi file JSON trực tiếp nếu server local không chạy.`,
      '- TUYỆT ĐỐI KHÔNG sửa `sessions`, `payments` hay bất kỳ file tài liệu gốc nào.',
    ].join('\n'),
    compact: [
      'NHIỆM VỤ: Soạn giáo án / phiếu bài tập buổi thường theo chế độ GỌN (`type: buoi`, tuân thủ AGENT_WORKFLOW.md và output-kit/STYLE_GUIDE.md).',
      '- Bám sát `gaps` đang mở, lỗi sai ở `sessions` gần nhất và chuyên đề `Cần ôn lại`/`Đang học` trong `roadmap`.',
      '- Dựa theo mẫu `output-kit/templates/buoi.md`: (1) Trọng tâm lý thuyết (<= 1 trang), (2) Bài tập thực hành vừa sức 90-120 phút, (3) `<!-- ANSWER_KEY -->` rồi Đáp án & Gợi ý chấm nhanh.',
      buildDocOutputLine(materialDir, 'buoi'),
    ].join('\n'),
    full: [
      'NHIỆM VỤ: Soạn học liệu Chuyên đề / Ôn thi TRỌN BỘ (`type: chuyende`, tuân thủ AGENT_WORKFLOW.md và output-kit/STYLE_GUIDE.md).',
      '- Dựa theo mẫu `output-kit/templates/chuyende.md`: Tóm tắt lý thuyết & Công thức cốt lõi, Phương pháp giải & Ví dụ minh họa, Bài tập tự luyện phân mức, `<!-- ANSWER_KEY -->` và Lời giải chi tiết & Đáp án.',
      buildDocOutputLine(materialDir, 'chuyende'),
      '- Xác nhận lệnh build thoát mã 0 (pass Pre-build Lint + Post-build QA Gate) và giữ nguyên toàn bộ tài liệu gốc.',
    ].join('\n'),
    exam: [
      'NHIỆM VỤ: Soạn Đề kiểm tra / Thi thử (`type: de`, tuân thủ AGENT_WORKFLOW.md và output-kit/STYLE_GUIDE.md).',
      '- Dựa theo mẫu `output-kit/templates/de.md`: Hộp `> **Lưu ý:**` hướng dẫn làm bài, các phần Trắc nghiệm / Tự luận kèm thang điểm rõ ràng, `<!-- ANSWER_KEY -->` và Đáp án & Biểu điểm chấm chi tiết.',
      buildDocOutputLine(materialDir, 'de'),
      '- Xác nhận lệnh build thoát mã 0 (pass Pre-build Lint + Post-build QA Gate), rà lại bản `-HS.docx` trước khi gửi và đảm bảo tổng điểm các câu khớp đề bài.',
    ].join('\n'),
  };

  return [
    `=== TUTOR HUB AGENT PROMPT (${mode.toUpperCase()}) ===`,
    `Mã học sinh: ${st.meta.id} | updatedAt hiện tại (expectedUpdatedAt): ${st.meta.updatedAt}`,
    `API cập nhật (ưu tiên): PUT ${apiOrigin}/api/students/${st.meta.id}`,
    `File JSON học sinh: data/students/${st.meta.id}.json (trong thư mục _tutor_hub)`,
    `Hướng dẫn vận hành: AGENT_WORKFLOW.md (trong thư mục _tutor_hub)`,
    '',
    modeInstructions[mode] || '',
    ...customBlock,
    ...askRuleBlock,
    '',
    '--- HỒ SƠ HỌC SINH ---',
    JSON.stringify(st.profile, null, 2),
    '',
    '--- LỘ TRÌNH (ROADMAP) ---',
    JSON.stringify(st.roadmap, null, 2),
    '',
    '--- LỖ HỔNG ĐANG MỞ (OPEN GAPS) ---',
    JSON.stringify(openGaps, null, 2),
    '',
    '--- 5 BUỔI HỌC GẦN NHẤT ---',
    JSON.stringify(recentSessions, null, 2),
    '',
    '--- TÀI LIỆU NGUỒN ĐƯỢC CHỌN (CHỈ ĐỌC) ---',
    pickedFiles.length > 0
      ? pickedFiles.map((f) => `- ${materialDir}\\${f.replaceAll('/', '\\')}`).join('\n')
      : '(Chưa tick tài liệu cụ thể — hãy hỏi hoặc dùng tài liệu phù hợp trong materialDir)',
  ].join('\n');
}

async function copyPromptPreviewText() {
  if (!getReadyCurrentStudent()) return;
  const text = els.promptPreview.value;
  if (!text.trim()) {
    showToast('Chưa có nội dung prompt để copy.', true);
    return;
  }

  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      showToast('Đã copy prompt vào clipboard!');
      return;
    }
  } catch {
    // Fallback to execCommand below
  }

  const details = els.promptPreview.closest('details');
  if (details) details.open = true;
  els.promptPreview.focus();
  els.promptPreview.select();

  let copied = false;
  try {
    copied = Boolean(document.execCommand && document.execCommand('copy'));
  } catch {
    copied = false;
  }

  if (copied) {
    showToast('Đã copy prompt vào clipboard!');
  } else {
    showToast('Không thể tự động copy. Prompt đã được bôi đen bên dưới — hãy nhấn Ctrl+C để copy thủ công.', true);
  }
}

async function copyPrompt(mode) {
  const st = getReadyCurrentStudent();
  if (!st) return;
  if (mode !== 'analyze' && !(st.profile?.materialDir || '').trim()) {
    showToast('Hãy cấu hình thư mục tài liệu (materialDir) trong "Sửa hồ sơ" trước khi soạn bài.', true);
    return;
  }
  els.promptPreview.value = buildPrompt(mode);
  await copyPromptPreviewText();
}

async function openSessionModal(studentId = state.selectedId, editSessionId = null) {
  const select = document.getElementById('session-student');
  select.innerHTML = state.students
    .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.profile.alias)}</option>`)
    .join('');

  const targetId = studentId || state.students[0]?.id;
  if (!targetId) {
    showToast('Hãy tạo học sinh trước khi log buổi học.', true);
    return;
  }
  select.value = targetId;

  const editIdInput = document.getElementById('session-edit-id');
  const dateInput = document.getElementById('session-date');
  const statusInput = document.getElementById('session-status');
  const quickNoteInput = document.getElementById('session-quick-note');
  const billableInput = document.getElementById('session-billable');
  const rateInput = document.getElementById('session-rate');
  const topicInput = document.getElementById('session-topic');
  const homeworkInput = document.getElementById('session-homework');
  const mistakesInput = document.getElementById('session-mistakes');
  const nextPlanInput = document.getElementById('session-next-plan');
  const detailsEl = document.getElementById('session-detailed-section');

  if (editSessionId && state.currentStudent?.meta.id === targetId) {
    const ses = state.currentStudent.sessions.find((s) => s.id === editSessionId);
    if (ses) {
      document.getElementById('modal-session-title').textContent = 'Chỉnh sửa buổi học';
      editIdInput.value = ses.id;
      select.disabled = true;
      dateInput.value = ses.date;
      statusInput.value = ses.status;
      quickNoteInput.value = ses.quickNote || '';
      billableInput.checked = Boolean(ses.billable);
      rateInput.value = ses.rateApplied;
      topicInput.value = ses.topic || '';
      homeworkInput.value = ses.homeworkStatus || '';
      mistakesInput.value = ses.mistakes || '';
      nextPlanInput.value = ses.nextPlan || '';
      detailsEl.open = true;
      openModal('modal-session');
      return;
    }
  }

  document.getElementById('modal-session-title').textContent = 'Quick Log buổi học';
  editIdInput.value = '';
  select.disabled = false;
  dateInput.value = getTodayDate();
  statusInput.value = 'taught';
  quickNoteInput.value = '';
  billableInput.checked = true;
  const studentSummary = state.students.find((s) => s.id === targetId);
  rateInput.value = studentSummary?.profile?.defaultRate ?? 0;
  topicInput.value = '';
  homeworkInput.value = '';
  mistakesInput.value = '';
  nextPlanInput.value = '';
  detailsEl.open = false;
  openModal('modal-session');
}

async function deleteSession(studentId, sessionId) {
  if (state.isLoadingDetail) {
    showToast('Đang tải hồ sơ học sinh, vui lòng đợi xong trước khi thao tác.', true);
    return;
  }
  if (!confirm('Xóa buổi học này?')) return;
  try {
    const expectedUpdatedAt =
      state.currentStudent?.meta.id === studentId ? state.currentStudent.meta.updatedAt : undefined;
    await api(`/api/students/${encodeURIComponent(studentId)}/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
      body: JSON.stringify({ expectedUpdatedAt }),
    });
    showToast('Đã xóa buổi học.');
    await loadStudents(true);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function deletePayment(studentId, paymentId) {
  if (state.isLoadingDetail) {
    showToast('Đang tải hồ sơ học sinh, vui lòng đợi xong trước khi thao tác.', true);
    return;
  }
  if (!confirm('Xóa bản ghi đóng tiền này?')) return;
  try {
    const expectedUpdatedAt =
      state.currentStudent?.meta.id === studentId ? state.currentStudent.meta.updatedAt : undefined;
    await api(`/api/students/${encodeURIComponent(studentId)}/payments/${encodeURIComponent(paymentId)}`, {
      method: 'DELETE',
      body: JSON.stringify({ expectedUpdatedAt }),
    });
    showToast('Đã xóa giao dịch đóng tiền.');
    await loadStudents(true);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function deleteAdjustment(studentId, adjustmentId) {
  if (state.isLoadingDetail) {
    showToast('Đang tải hồ sơ học sinh, vui lòng đợi xong trước khi thao tác.', true);
    return;
  }
  if (!confirm('Xóa bút toán điều chỉnh này?')) return;
  try {
    const expectedUpdatedAt =
      state.currentStudent?.meta.id === studentId ? state.currentStudent.meta.updatedAt : undefined;
    await api(`/api/students/${encodeURIComponent(studentId)}/adjustments/${encodeURIComponent(adjustmentId)}`, {
      method: 'DELETE',
      body: JSON.stringify({ expectedUpdatedAt }),
    });
    showToast('Đã xóa bút toán điều chỉnh.');
    await loadStudents(true);
  } catch (err) {
    showToast(err.message, true);
  }
}

function openProfileModal(mode) {
  document.getElementById('profile-mode').value = mode;
  const idInput = document.getElementById('profile-id');
  const idWrap = document.getElementById('profile-id-wrap');

  if (mode === 'create') {
    document.getElementById('modal-profile-title').textContent = 'Thêm học sinh mới';
    idWrap.classList.remove('hidden');
    idInput.required = true;
    idInput.value = '';
    document.getElementById('profile-alias').value = '';
    document.getElementById('profile-grade').value = '';
    document.getElementById('profile-subject').value = 'Toán';
    document.getElementById('profile-rate').value = 250000;
    document.getElementById('profile-textbook').value = '';
    document.getElementById('profile-schedule').value = '';
    document.getElementById('profile-material-dir').value = '';
    document.getElementById('profile-goal').value = '';
    document.getElementById('profile-notes').value = '';
    document.getElementById('profile-active').checked = true;
  } else {
    const st = getReadyCurrentStudent();
    if (!st) return;
    document.getElementById('modal-profile-title').textContent = `Sửa hồ sơ — ${st.profile.alias}`;
    idWrap.classList.add('hidden');
    idInput.required = false;
    document.getElementById('profile-alias').value = st.profile.alias || '';
    document.getElementById('profile-grade').value = st.profile.grade || '';
    document.getElementById('profile-subject').value = st.profile.subject || '';
    document.getElementById('profile-rate').value = st.profile.defaultRate ?? 0;
    document.getElementById('profile-textbook').value = st.profile.textbook || '';
    document.getElementById('profile-schedule').value = st.profile.schedule || '';
    document.getElementById('profile-material-dir').value = st.profile.materialDir || '';
    document.getElementById('profile-goal').value = st.profile.goal || '';
    document.getElementById('profile-notes').value = st.profile.notes || '';
    document.getElementById('profile-active').checked = st.profile.active !== false;
  }
  openModal('modal-profile');
}

function openRoadmapModal(editId = null) {
  const st = getReadyCurrentStudent();
  if (!st) return;
  const editInput = document.getElementById('roadmap-edit-id');

  if (editId) {
    const item = st.roadmap.find((r) => r.id === editId);
    if (!item) return;
    document.getElementById('modal-roadmap-title').textContent = 'Sửa chuyên đề lộ trình';
    editInput.value = item.id;
    document.getElementById('roadmap-topic').value = item.topic;
    document.getElementById('roadmap-exam-date').value = item.targetExamDate || '';
    document.getElementById('roadmap-status').value = item.status;
    document.getElementById('roadmap-mastery').value = item.mastery;
    document.getElementById('roadmap-note').value = item.note || '';
  } else {
    document.getElementById('modal-roadmap-title').textContent = 'Thêm chuyên đề lộ trình';
    editInput.value = '';
    document.getElementById('roadmap-topic').value = '';
    document.getElementById('roadmap-exam-date').value = '';
    document.getElementById('roadmap-status').value = 'Chưa học';
    document.getElementById('roadmap-mastery').value = 'Chưa đánh giá';
    document.getElementById('roadmap-note').value = '';
  }
  openModal('modal-roadmap');
}

async function deleteRoadmap(roadmapId) {
  const st = getReadyCurrentStudent();
  if (!st || !confirm('Xóa chuyên đề này khỏi lộ trình?')) return;
  try {
    const roadmap = st.roadmap.filter((r) => r.id !== roadmapId);
    await api(`/api/students/${encodeURIComponent(st.meta.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ expectedUpdatedAt: st.meta.updatedAt, roadmap }),
    });
    showToast('Đã xóa chuyên đề.');
    await loadStudents(true);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function toggleGapStatus(gapId) {
  const st = getReadyCurrentStudent();
  if (!st) return;
  try {
    const now = new Date().toISOString();
    const gaps = st.gaps.map((g) => {
      if (g.id !== gapId) return g;
      const nextStatus = g.status === 'open' ? 'resolved' : 'open';
      return {
        ...g,
        status: nextStatus,
        resolvedAt: nextStatus === 'resolved' ? now : null,
      };
    });
    await api(`/api/students/${encodeURIComponent(st.meta.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ expectedUpdatedAt: st.meta.updatedAt, gaps }),
    });
    showToast('Đã cập nhật trạng thái lỗ hổng.');
    await loadStudents(true);
  } catch (err) {
    showToast(err.message, true);
  }
}

async function deleteGap(gapId) {
  const st = getReadyCurrentStudent();
  if (!st || !confirm('Xóa lỗ hổng này?')) return;
  try {
    const gaps = st.gaps.filter((g) => g.id !== gapId);
    await api(`/api/students/${encodeURIComponent(st.meta.id)}`, {
      method: 'PUT',
      body: JSON.stringify({ expectedUpdatedAt: st.meta.updatedAt, gaps }),
    });
    showToast('Đã xóa lỗ hổng.');
    await loadStudents(true);
  } catch (err) {
    showToast(err.message, true);
  }
}

function openPaymentModal(studentId = state.selectedId) {
  const select = document.getElementById('payment-student');
  select.innerHTML = state.students
    .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.profile.alias)}</option>`)
    .join('');
  if (studentId) select.value = studentId;
  document.getElementById('payment-date').value = getTodayDate();
  const st = state.students.find((s) => s.id === select.value);
  document.getElementById('payment-amount').value = st?.profile?.defaultRate ? st.profile.defaultRate * 4 : 1000000;
  document.getElementById('payment-method').value = 'Chuyển khoản';
  document.getElementById('payment-note').value = '';
  openModal('modal-payment');
}

function updateAdjustmentPreview() {
  const previewEl = document.getElementById('adjustment-preview');
  const studentId = document.getElementById('adjustment-student').value;
  const st = state.students.find((s) => s.id === studentId);
  const rate = Number(st?.profile?.defaultRate || 0);
  const sessions = Number(document.getElementById('adjustment-sessions').value || 0);
  const direction = document.getElementById('adjustment-direction').value;
  if (rate <= 0) {
    previewEl.textContent = 'Học sinh chưa có đơn giá mặc định (> 0) — hãy chuyển sang nhập theo số tiền (VNĐ).';
    return;
  }
  const total = Math.round(sessions * rate);
  const signed = direction === 'credit' ? -total : total;
  previewEl.textContent = `Quy đổi: ${sessions} buổi × ${formatMoney(rate)} = ${formatSignedMoney(signed)}`;
}

function syncAdjustmentModeUI() {
  const modeSelect = document.getElementById('adjustment-mode');
  const st = state.students.find((s) => s.id === document.getElementById('adjustment-student').value);
  const hasRate = Number(st?.profile?.defaultRate || 0) > 0;
  const sessionsOption = modeSelect.querySelector('option[value="sessions"]');
  if (sessionsOption) sessionsOption.disabled = !hasRate;
  if (!hasRate && modeSelect.value === 'sessions') {
    modeSelect.value = 'amount';
  }

  const sessionsWrap = document.getElementById('adjustment-sessions-wrap');
  const amountWrap = document.getElementById('adjustment-amount-wrap');
  const sessionsInput = document.getElementById('adjustment-sessions');
  const amountInput = document.getElementById('adjustment-amount');

  const isSessions = modeSelect.value === 'sessions';
  sessionsWrap.classList.toggle('hidden', !isSessions);
  amountWrap.classList.toggle('hidden', isSessions);
  sessionsInput.disabled = !isSessions;
  sessionsInput.required = isSessions;
  amountInput.disabled = isSessions;
  amountInput.required = !isSessions;
  if (isSessions) updateAdjustmentPreview();
}

function openAdjustmentModal(studentId = state.selectedId, editId = null) {
  const select = document.getElementById('adjustment-student');
  select.innerHTML = state.students
    .map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.profile.alias)}</option>`)
    .join('');

  const editInput = document.getElementById('adjustment-edit-id');
  if (editId) {
    const st = getReadyCurrentStudent();
    if (!st) return;
    const item = (st.adjustments || []).find((a) => a.id === editId);
    if (!item) return;

    select.value = st.meta.id;
    select.disabled = true;
    editInput.value = item.id;
    document.getElementById('modal-adjustment-title').textContent = 'Sửa điều chỉnh học phí';
    document.getElementById('adjustment-date').value = item.date;
    document.getElementById('adjustment-direction').value = item.amount < 0 ? 'credit' : 'debit';
    document.getElementById('adjustment-mode').value = 'amount';
    document.getElementById('adjustment-sessions').value = 1;
    document.getElementById('adjustment-amount').value = Math.abs(item.amount);
    document.getElementById('adjustment-reason').value = item.reason;
  } else {
    select.disabled = false;
    if (studentId) select.value = studentId;
    const st = state.students.find((s) => s.id === select.value);
    const rate = Number(st?.profile?.defaultRate || 0);

    editInput.value = '';
    document.getElementById('modal-adjustment-title').textContent = 'Điều chỉnh học phí';
    document.getElementById('adjustment-date').value = getTodayDate();
    document.getElementById('adjustment-direction').value = 'debit';
    document.getElementById('adjustment-mode').value = rate > 0 ? 'sessions' : 'amount';
    document.getElementById('adjustment-sessions').value = 1;
    document.getElementById('adjustment-amount').value = rate > 0 ? rate : 250000;
    document.getElementById('adjustment-reason').value = '';
  }

  syncAdjustmentModeUI();
  openModal('modal-adjustment');
}

async function openBackupsModal(studentId = null, isCorrupted = false) {
  const targetId = studentId || getReadyCurrentStudent()?.meta?.id;
  if (!targetId) return;
  const listEl = document.getElementById('backups-list');
  listEl.innerHTML = '<p class="muted">Đang tải danh sách backup...</p>';
  openModal('modal-backups');

  try {
    const data = await api(`/api/students/${encodeURIComponent(targetId)}/backups`);
    const backups = data.backups || [];
    if (backups.length === 0) {
      listEl.innerHTML = '<p class="muted">Chưa có bản backup nào (backup tự tạo khi có chỉnh sửa).</p>';
      return;
    }
    listEl.innerHTML = backups
      .map(
        (b) => `
        <div class="list-card">
          <div class="list-card-top">
            <div>
              <strong>${escapeHtml(b.filename)}</strong>
              <p class="muted">${escapeHtml(new Date(b.createdAt).toLocaleString('vi-VN'))} · ${b.size} bytes</p>
            </div>
            <button type="button" class="btn btn-sm btn-secondary" data-restore-backup="${escapeHtml(b.filename)}">Khôi phục</button>
          </div>
        </div>
      `
      )
      .join('');

    listEl.querySelectorAll('[data-restore-backup]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm(`Khôi phục dữ liệu từ bản "${btn.dataset.restoreBackup}"?`)) return;
        try {
          const payload = { filename: btn.dataset.restoreBackup };
          if (!isCorrupted && state.currentStudent?.meta?.id === targetId) {
            payload.expectedUpdatedAt = state.currentStudent.meta.updatedAt;
          }
          await api(`/api/students/${encodeURIComponent(targetId)}/backups/restore`, {
            method: 'POST',
            body: JSON.stringify(payload),
          });
          closeModal('modal-backups');
          showToast('Đã khôi phục dữ liệu thành công.');
          state.selectedId = targetId;
          await loadStudents(true);
        } catch (err) {
          showToast(err.message, true);
        }
      });
    });
  } catch (err) {
    listEl.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
  }
}

function setupEventListeners() {
  els.navTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      state.activeView = tab.dataset.view;
      els.navTabs.forEach((t) => t.classList.toggle('active', t === tab));
      els.viewStudent.classList.toggle('hidden', state.activeView !== 'student');
      els.viewTuition.classList.toggle('hidden', state.activeView !== 'tuition');
    });
  });

  document.querySelectorAll('[data-close]').forEach((el) => {
    el.addEventListener('click', () => closeModal(el.dataset.close));
  });

  els.btnReloadConflict.addEventListener('click', async () => {
    await loadStudents(true);
    showToast('Đã tải lại dữ liệu mới nhất từ đĩa.');
  });

  document.getElementById('btn-open-quick-log').addEventListener('click', () => openSessionModal(state.selectedId));
  document.getElementById('btn-quick-log-current').addEventListener('click', () => openSessionModal(state.selectedId));
  document.getElementById('btn-add-student').addEventListener('click', () => openProfileModal('create'));
  document.getElementById('btn-edit-profile').addEventListener('click', () => openProfileModal('edit'));
  document.getElementById('btn-open-backups').addEventListener('click', () => openBackupsModal());
  document.getElementById('btn-add-roadmap').addEventListener('click', () => openRoadmapModal(null));
  document.getElementById('btn-add-gap').addEventListener('click', () => {
    if (!getReadyCurrentStudent()) return;
    document.getElementById('gap-title').value = '';
    document.getElementById('gap-detail').value = '';
    openModal('modal-gap');
  });
  document.getElementById('btn-open-payment-modal').addEventListener('click', () => openPaymentModal(state.selectedId));
  document.getElementById('btn-open-adjustment-modal').addEventListener('click', () => openAdjustmentModal(state.selectedId));
  document.getElementById('btn-add-student-adjustment').addEventListener('click', () => {
    const st = getReadyCurrentStudent();
    if (!st) return;
    openAdjustmentModal(st.meta.id);
  });
  document.getElementById('adjustment-student').addEventListener('change', syncAdjustmentModeUI);
  document.getElementById('adjustment-direction').addEventListener('change', updateAdjustmentPreview);
  document.getElementById('adjustment-sessions').addEventListener('input', updateAdjustmentPreview);
  document.getElementById('adjustment-mode').addEventListener('change', syncAdjustmentModeUI);

  document.getElementById('btn-select-all-files').addEventListener('click', () => {
    state.filesResult.files.forEach((f) => state.selectedFiles.add(f.relativePath));
    renderMaterialFiles();
  });
  document.getElementById('btn-clear-files').addEventListener('click', () => {
    state.selectedFiles.clear();
    renderMaterialFiles();
  });
  document.getElementById('btn-refresh-files').addEventListener('click', async () => {
    const targetId = state.selectedId;
    const seq = state.detailLoadSeq;
    if (!targetId) return;
    try {
      const filesData = await api(`/api/students/${encodeURIComponent(targetId)}/files`);
      if (state.selectedId !== targetId || state.detailLoadSeq !== seq) return;
      state.filesResult = filesData;
      renderMaterialFiles();
      showToast('Đã quét lại thư mục tài liệu.');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.querySelectorAll('.prompt-copy-btn').forEach((btn) => {
    btn.addEventListener('click', () => copyPrompt(btn.dataset.mode));
  });
  document.getElementById('btn-copy-prompt-preview')?.addEventListener('click', copyPromptPreviewText);

  els.tuitionMonthFilter.addEventListener('change', () => {
    state.tuitionMonthFilter = els.tuitionMonthFilter.value;
    renderTuitionDetail();
  });

  document.getElementById('session-student').addEventListener('change', (e) => {
    const st = state.students.find((s) => s.id === e.target.value);
    if (st && !document.getElementById('session-edit-id').value) {
      document.getElementById('session-rate').value = st.profile.defaultRate ?? 0;
    }
  });

  document.getElementById('session-status').addEventListener('change', (e) => {
    document.getElementById('session-billable').checked = e.target.value !== 'cancelled';
  });

  document.getElementById('form-session').addEventListener('submit', async (e) => {
    e.preventDefault();
    const studentId = document.getElementById('session-student').value;
    const editId = document.getElementById('session-edit-id').value;
    const payload = {
      date: document.getElementById('session-date').value,
      status: document.getElementById('session-status').value,
      quickNote: document.getElementById('session-quick-note').value,
      billable: document.getElementById('session-billable').checked,
      rateApplied: Number(document.getElementById('session-rate').value || 0),
      topic: document.getElementById('session-topic').value,
      homeworkStatus: document.getElementById('session-homework').value,
      mistakes: document.getElementById('session-mistakes').value,
      nextPlan: document.getElementById('session-next-plan').value,
      expectedUpdatedAt:
        state.currentStudent?.meta.id === studentId
          ? state.currentStudent.meta.updatedAt
          : state.students.find((s) => s.id === studentId)?.meta?.updatedAt,
    };

    try {
      if (editId) {
        await api(`/api/students/${encodeURIComponent(studentId)}/sessions/${encodeURIComponent(editId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showToast('Đã cập nhật buổi học.');
      } else {
        await api(`/api/students/${encodeURIComponent(studentId)}/sessions`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('Đã lưu Quick Log buổi học!');
      }
      closeModal('modal-session');
      state.selectedId = studentId;
      await loadStudents(true);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('form-profile').addEventListener('submit', async (e) => {
    e.preventDefault();
    const mode = document.getElementById('profile-mode').value;
    const profile = {
      alias: document.getElementById('profile-alias').value.trim(),
      grade: document.getElementById('profile-grade').value.trim(),
      subject: document.getElementById('profile-subject').value.trim(),
      defaultRate: Number(document.getElementById('profile-rate').value || 0),
      textbook: document.getElementById('profile-textbook').value.trim(),
      schedule: document.getElementById('profile-schedule').value.trim(),
      materialDir: document.getElementById('profile-material-dir').value.trim(),
      goal: document.getElementById('profile-goal').value.trim(),
      notes: document.getElementById('profile-notes').value.trim(),
      active: document.getElementById('profile-active').checked,
    };

    try {
      if (mode === 'create') {
        const id = document.getElementById('profile-id').value.trim();
        await api('/api/students', {
          method: 'POST',
          body: JSON.stringify({ meta: { id }, profile }),
        });
        state.selectedId = id;
        showToast('Đã tạo học sinh mới.');
      } else {
        const st = getReadyCurrentStudent();
        if (!st) return;
        await api(`/api/students/${encodeURIComponent(st.meta.id)}`, {
          method: 'PUT',
          body: JSON.stringify({ expectedUpdatedAt: st.meta.updatedAt, profile }),
        });
        showToast('Đã cập nhật hồ sơ học sinh.');
      }
      closeModal('modal-profile');
      await loadStudents(true);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('form-roadmap').addEventListener('submit', async (e) => {
    e.preventDefault();
    const st = getReadyCurrentStudent();
    if (!st) return;
    const editId = document.getElementById('roadmap-edit-id').value;
    const now = new Date().toISOString();
    const item = {
      id: editId || `rm_${crypto.randomUUID().slice(0, 8)}`,
      topic: document.getElementById('roadmap-topic').value.trim(),
      targetExamDate: document.getElementById('roadmap-exam-date').value.trim(),
      status: document.getElementById('roadmap-status').value,
      mastery: document.getElementById('roadmap-mastery').value,
      note: document.getElementById('roadmap-note').value.trim(),
      updatedAt: now,
    };

    const roadmap = editId
      ? st.roadmap.map((r) => (r.id === editId ? item : r))
      : [...st.roadmap, item];

    try {
      await api(`/api/students/${encodeURIComponent(st.meta.id)}`, {
        method: 'PUT',
        body: JSON.stringify({ expectedUpdatedAt: st.meta.updatedAt, roadmap }),
      });
      closeModal('modal-roadmap');
      showToast('Đã lưu chuyên đề lộ trình.');
      await loadStudents(true);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('form-gap').addEventListener('submit', async (e) => {
    e.preventDefault();
    const st = getReadyCurrentStudent();
    if (!st) return;
    const now = new Date().toISOString();
    const newGap = {
      id: `gap_${crypto.randomUUID().slice(0, 8)}`,
      title: document.getElementById('gap-title').value.trim(),
      detail: document.getElementById('gap-detail').value.trim(),
      status: 'open',
      createdAt: now,
      resolvedAt: null,
    };

    try {
      await api(`/api/students/${encodeURIComponent(st.meta.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          expectedUpdatedAt: st.meta.updatedAt,
          gaps: [...st.gaps, newGap],
        }),
      });
      closeModal('modal-gap');
      showToast('Đã thêm lỗ hổng kiến thức.');
      await loadStudents(true);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('form-payment').addEventListener('submit', async (e) => {
    e.preventDefault();
    const studentId = document.getElementById('payment-student').value;
    const payload = {
      date: document.getElementById('payment-date').value,
      amount: Number(document.getElementById('payment-amount').value),
      method: document.getElementById('payment-method').value.trim(),
      note: document.getElementById('payment-note').value.trim(),
      expectedUpdatedAt:
        state.currentStudent?.meta.id === studentId
          ? state.currentStudent.meta.updatedAt
          : state.students.find((s) => s.id === studentId)?.meta?.updatedAt,
    };

    try {
      await api(`/api/students/${encodeURIComponent(studentId)}/payments`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      closeModal('modal-payment');
      showToast('Đã ghi nhận thanh toán.');
      state.selectedId = studentId;
      await loadStudents(true);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  document.getElementById('form-adjustment').addEventListener('submit', async (e) => {
    e.preventDefault();
    const studentId = document.getElementById('adjustment-student').value;
    const editId = document.getElementById('adjustment-edit-id').value;
    const direction = document.getElementById('adjustment-direction').value;
    const mode = document.getElementById('adjustment-mode').value;
    const st = state.students.find((s) => s.id === studentId);
    const rate = Number(st?.profile?.defaultRate || 0);

    const positiveAmount =
      mode === 'sessions'
        ? Math.round(Number(document.getElementById('adjustment-sessions').value || 0) * rate)
        : Number(document.getElementById('adjustment-amount').value || 0);

    if (!Number.isFinite(positiveAmount) || positiveAmount <= 0) {
      showToast('Số tiền điều chỉnh phải lớn hơn 0.', true);
      return;
    }

    const reason = document.getElementById('adjustment-reason').value.trim();
    if (!reason) {
      showToast('Vui lòng nhập lý do điều chỉnh.', true);
      return;
    }

    const payload = {
      date: document.getElementById('adjustment-date').value,
      amount: direction === 'credit' ? -positiveAmount : positiveAmount,
      reason,
      expectedUpdatedAt:
        state.currentStudent?.meta.id === studentId
          ? state.currentStudent.meta.updatedAt
          : st?.meta?.updatedAt,
    };

    try {
      if (editId) {
        await api(`/api/students/${encodeURIComponent(studentId)}/adjustments/${encodeURIComponent(editId)}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showToast('Đã cập nhật bút toán điều chỉnh.');
      } else {
        await api(`/api/students/${encodeURIComponent(studentId)}/adjustments`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('Đã lưu bút toán điều chỉnh.');
      }
      closeModal('modal-adjustment');
      state.selectedId = studentId;
      await loadStudents(true);
    } catch (err) {
      showToast(err.message, true);
    }
  });
}

setupEventListeners();
loadStudents(false).catch((err) => showToast(err.message, true));
