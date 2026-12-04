/* =========================================================
   缺口挖掘助手 · MVP v0.1
   原生 JS；真实 API 轮询；无外部依赖。
   ========================================================= */

'use strict';

const MB = 1024 * 1024;
const STORAGE_KEY = 'gapMinerMvpJobId';
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

const state = {
  files: [],
  mode: 'user',
  jobId: null,
  job: null,
  report: null,
  pollTimer: null,
  pollFailures: 0,
  starting: false,
  demoBusy: false,
  retrying: false,
  cancelling: false,
  activeTab: 'gaps',
  filters: { type: 'all', strength: 'all' },
  currentGapId: null
};

let localFileCounter = 0;

/* ------------------------------ 基础工具 ------------------------------ */

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));
}

function formatSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes >= MB) return `${(bytes / MB).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

function formatEta(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return '--';
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return `${minutes} 分 ${rest} 秒`;
}

let toastTimer = null;
function toast(message) {
  const element = $('#toast');
  if (!element) return;
  element.textContent = message;
  element.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove('show'), 2800);
}

function showScreen(name) {
  $$('.screen').forEach((screen) => screen.classList.toggle('active', screen.id === `screen-${name}`));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function setUploadError(message) {
  const element = $('#upload-error');
  if (!message) {
    element.hidden = true;
    element.textContent = '';
    return;
  }
  element.textContent = message;
  element.hidden = false;
}

async function api(path, options = {}) {
  const response = await fetch(path, options);
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch (err) { data = null; }
  }
  if (!response.ok) {
    const error = new Error((data && data.error) || `请求失败（HTTP ${response.status}）`);
    error.status = response.status;
    error.code = data && data.code;
    error.data = data;
    throw error;
  }
  return data;
}

function isTerminalStatus(status) {
  return ['completed', 'partial', 'failed', 'cancelled'].includes(status);
}

function saveJobId(jobId) {
  try { localStorage.setItem(STORAGE_KEY, jobId); } catch (err) { /* 忽略 */ }
}

function readJobId() {
  try { return localStorage.getItem(STORAGE_KEY); } catch (err) { return null; }
}

function clearStoredJobId() {
  try { localStorage.removeItem(STORAGE_KEY); } catch (err) { /* 忽略 */ }
}

function statusLabel(status) {
  if (status === 'ready') return ['待上传', 'status-pending'];
  if (status === 'pending') return ['待处理', 'status-pending'];
  if (status === 'parsing') return ['处理中', 'status-warn'];
  if (status === 'success') return ['解析成功', 'status-ok'];
  if (status === 'failed') return ['失败', 'status-fail'];
  if (status === 'skipped') return ['已跳过', 'status-dup'];
  if (status === 'invalid') return ['不可上传', 'status-fail'];
  return ['待处理', 'status-pending'];
}

function strengthBadge(strength) {
  const value = ['A', 'B', 'C'].includes(strength) ? strength : 'C';
  return `<span class="strength strength-${value.toLowerCase()}">${value}</span>`;
}

function typeClass(type) {
  if (type === '理论缺口') return 'theory';
  if (type === '方法缺口') return 'method';
  if (type === '结论冲突') return 'conflict';
  return '';
}

function failureStageLabel(stage) {
  if (stage === 'validating') return '校验';
  if (stage === 'parsing') return '解析';
  if (stage === 'extracting') return '抽取';
  return stage || '处理';
}

/* ------------------------------ 上传 ------------------------------ */

function renderFileList() {
  const list = $('#file-list');
  const empty = $('#file-empty');
  $('#file-count-label').textContent = `${state.files.length} 个文件`;
  if (!state.files.length) {
    list.innerHTML = '';
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  list.innerHTML = state.files.map((file) => {
    const [label, className] = statusLabel(file.status);
    const invalid = file.status === 'invalid';
    const reason = file.reason ? ` · ${file.reason}` : '';
    return `
      <div class="file-row ${invalid ? 'invalid' : ''}" data-id="${escapeHtml(file.id)}">
        <div>
          <div class="file-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</div>
          <div class="file-meta ${invalid ? 'file-error' : ''}">${formatSize(file.size)}${escapeHtml(reason)}</div>
        </div>
        <span class="status-pill ${className}">${label}</span>
        <button class="file-remove" type="button" data-remove="${escapeHtml(file.id)}" aria-label="移除 ${escapeHtml(file.name)}">移除</button>
      </div>`;
  }).join('');
}

function updateSummary() {
  const valid = state.files.filter((file) => file.status === 'ready');
  const totalBytes = valid.reduce((sum, file) => sum + file.size, 0);
  $('#summary-files').textContent = String(valid.length);
  $('#summary-size').textContent = formatSize(totalBytes);
  const modeLabel = state.mode === 'normal' ? '示例 · 正常'
    : state.mode === 'sparse' ? '示例 · 稀疏'
      : state.mode === 'allfail' ? '示例 · 全部失败'
        : '自备文件';
  $('#summary-mode').textContent = modeLabel;
}

function addFiles(fileList) {
  const incoming = Array.from(fileList || []);
  if (!incoming.length) return;
  let added = 0;
  for (const file of incoming) {
    if (state.files.length >= 100) {
      toast('单次最多 100 个文件；请分批上传。');
      break;
    }
    const duplicate = state.files.some((item) => item.name === file.name && item.size === file.size);
    if (duplicate) {
      toast(`已跳过重复文件：${file.name}`);
      continue;
    }
    let status = 'ready';
    let reason = '';
    if (!/\.pdf$/i.test(file.name)) {
      status = 'invalid';
      reason = '仅支持 .pdf 文件';
    } else if (file.size === 0) {
      status = 'invalid';
      reason = '零字节文件，无法解析';
    } else if (file.size > 50 * MB) {
      status = 'invalid';
      reason = '超过单文件 50MB 限制';
    } else {
      const total = state.files
        .filter((item) => item.status === 'ready')
        .reduce((sum, item) => sum + item.size, 0) + file.size;
      if (total > 200 * MB) {
        status = 'invalid';
        reason = '超过单次 200MB 总大小限制';
      }
    }
    state.files.push({
      id: `local-${Date.now()}-${++localFileCounter}`,
      file,
      name: file.name,
      size: file.size,
      status,
      reason
    });
    added += 1;
  }
  state.mode = 'user';
  setUploadError('');
  renderFileList();
  updateSummary();
  if (added) toast(`已加入 ${added} 个文件；请确认授权后开始分析。`);
}

function clearFiles() {
  state.files = [];
  state.mode = 'user';
  setUploadError('');
  renderFileList();
  updateSummary();
  toast('已清空文件清单');
}

function setDemoButtonsDisabled(disabled) {
  ['btn-sample-normal', 'btn-sample-normal-side', 'btn-sample-sparse', 'btn-sample-allfail'].forEach((id) => {
    const button = document.getElementById(id);
    if (button) button.disabled = disabled;
  });
}

function attachJob(jobId, mode) {
  state.jobId = jobId;
  state.job = null;
  state.report = null;
  state.mode = mode || state.mode;
  state.pollFailures = 0;
  state.activeTab = 'gaps';
  state.filters = { type: 'all', strength: 'all' };
  saveJobId(jobId);
  showProcessing();
  schedulePoll(250);
}

async function startUpload() {
  if (state.starting || state.demoBusy) return;
  setUploadError('');
  if (!state.files.length) {
    setUploadError('请先选择 PDF 文件，或直接体验示例。');
    toast('还没有文件。');
    return;
  }
  const valid = state.files.filter((file) => file.status === 'ready' && file.file);
  if (!valid.length) {
    setUploadError('没有可提交的有效 PDF；请移除不可用文件或重新选择。');
    toast('没有可提交的有效 PDF。');
    return;
  }
  if (!$('#privacy-check').checked) {
    setUploadError('请先确认文献使用授权。');
    toast('请勾选文献使用授权。');
    $('#privacy-check').focus();
    return;
  }

  state.starting = true;
  const startButton = $('#btn-start');
  startButton.disabled = true;
  startButton.textContent = '正在上传…';
  try {
    const formData = new FormData();
    valid.forEach((file) => formData.append('files', file.file, file.name));
    const direction = $('#direction-input').value.trim();
    if (direction) formData.append('direction', direction);
    const data = await api('/api/analyze', { method: 'POST', body: formData });
    const skipped = state.files.length - valid.length;
    if (skipped > 0) toast(`已提交 ${valid.length} 个有效文件；${skipped} 个未通过前端校验，未提交。`);
    attachJob(data.jobId, 'user');
  } catch (err) {
    setUploadError(err.message);
    toast(err.message);
  } finally {
    state.starting = false;
    startButton.disabled = false;
    startButton.textContent = '开始分析';
  }
}

async function startDemo(mode) {
  if (state.starting || state.demoBusy) return;
  state.demoBusy = true;
  setDemoButtonsDisabled(true);
  setUploadError('');
  try {
    const direction = $('#direction-input').value.trim();
    const data = await api('/api/demo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, direction })
    });
    attachJob(data.jobId, mode);
    const label = mode === 'normal' ? '20 篇正常示例' : mode === 'sparse' ? '10 篇稀疏示例' : '5 个失败示例';
    toast(`已创建${label}；服务端正在生成 PDF 并真实解析。`);
  } catch (err) {
    setUploadError(err.message);
    toast(err.message);
  } finally {
    state.demoBusy = false;
    setDemoButtonsDisabled(false);
  }
}

/* ------------------------------ 处理中 ------------------------------ */

function setProgress(percent, etaSeconds) {
  const value = Math.max(0, Math.min(100, Math.round(percent || 0)));
  $('#proc-bar').style.width = `${value}%`;
  $('#proc-percent').textContent = `${value}%`;
  $('.progress-track').setAttribute('aria-valuenow', String(value));
  $('#proc-eta').textContent = value >= 100
    ? '完成'
    : etaSeconds == null ? '预计剩余 --' : `预计剩余 ${formatEta(etaSeconds)}`;
}

function renderSteps(steps) {
  const list = $('#proc-steps');
  if (!Array.isArray(steps) || !steps.length) {
    list.innerHTML = '';
    return;
  }
  const stateText = {
    pending: '等待',
    active: '进行中',
    done: '完成',
    failed: '失败',
    cancelled: '已取消'
  };
  list.innerHTML = steps.map((step, index) => {
    const stateName = step.state || 'pending';
    const dot = stateName === 'done' ? '✓' : String(index + 1);
    return `
      <li class="step-item ${stateName}">
        <span class="step-dot">${dot}</span>
        <span class="step-name">${escapeHtml(step.label)}</span>
        <span class="step-state">${stateText[stateName] || '等待'}</span>
      </li>`;
  }).join('');
}

function renderPlaceholderSteps() {
  renderSteps([
    { label: '校验文件', state: 'pending' },
    { label: '解析 PDF', state: 'pending' },
    { label: '单篇抽取', state: 'pending' },
    { label: '缺口识别', state: 'pending' },
    { label: '证据验证', state: 'pending' },
    { label: '选题生成', state: 'pending' }
  ]);
}

function showProcessing() {
  stopPolling();
  showScreen('processing');
  $('#cancel-panel').hidden = true;
  $('#btn-cancel').disabled = false;
  $('#btn-cancel').textContent = '取消分析';
  $('#proc-subtitle').textContent = '正在创建任务…';
  $('#proc-count').textContent = '0 / 0';
  $('#proc-file-list').innerHTML = '<div class="empty-inline">正在创建任务…</div>';
  renderPlaceholderSteps();
  setProgress(0, null);
}

function renderProcessing(job) {
  const counts = job.counts || { total: 0, success: 0, failed: 0, skipped: 0 };
  const progress = job.status === 'completed' || job.status === 'partial' ? 100 : job.progress;
  setProgress(progress, job.etaSeconds);
  renderSteps(job.steps);
  $('#proc-subtitle').textContent = `${job.stageLabel || '处理中'} · 成功 ${counts.success} / 失败 ${counts.failed} / 跳过 ${counts.skipped}`;
  $('#proc-count').textContent = `${counts.success + counts.failed + counts.skipped} / ${counts.total}`;

  const cancelButton = $('#btn-cancel');
  if (job.cancelRequested) {
    cancelButton.disabled = true;
    cancelButton.textContent = '取消中…';
  } else if (isTerminalStatus(job.status)) {
    cancelButton.disabled = true;
    cancelButton.textContent = '已结束';
  } else {
    cancelButton.disabled = false;
    cancelButton.textContent = '取消分析';
  }
  $('#cancel-panel').hidden = !(job.status === 'cancelled' || job.cancelled);

  const list = $('#proc-file-list');
  if (!job.files || !job.files.length) {
    list.innerHTML = '<div class="empty-inline">正在生成示例语料…</div>';
    return;
  }
  list.innerHTML = job.files.map((file) => {
    const [label, className] = statusLabel(file.status);
    const reason = file.failureReason
      ? `<div class="proc-file-sub error">${escapeHtml(file.failureReason)}</div>`
      : `<div class="proc-file-sub">${formatSize(file.size)}${file.pages ? ` · ${file.pages} 页` : ''}</div>`;
    return `
      <div class="proc-file-row">
        <div class="proc-file-main">
          <div class="proc-file-name" title="${escapeHtml(file.name)}">${escapeHtml(file.name)}</div>
          ${reason}
        </div>
        <div class="row-actions"><span class="status-pill ${className}">${label}</span></div>
      </div>`;
  }).join('');
}

function stopPolling() {
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = null;
  }
}

function schedulePoll(delay = 900) {
  stopPolling();
  state.pollTimer = setTimeout(pollJob, delay);
}

async function pollJob() {
  if (!state.jobId) return;
  try {
    const job = await api(`/api/jobs/${encodeURIComponent(state.jobId)}`);
    state.pollFailures = 0;
    state.job = job;
    renderProcessing(job);
    if (isTerminalStatus(job.status)) {
      stopPolling();
      await loadResult(job);
    } else {
      schedulePoll(900);
    }
  } catch (err) {
    if (err.status === 404) {
      clearStoredJobId();
      state.jobId = null;
      state.job = null;
      stopPolling();
      showScreen('upload');
      setUploadError('任务不存在或已过期（TTL 24 小时）。请重新开始分析。');
      toast('任务不存在或已过期。');
      return;
    }
    state.pollFailures += 1;
    if (state.pollFailures >= 5) {
      stopPolling();
      toast(`无法刷新分析状态：${err.message}。请检查服务端是否运行。`);
      return;
    }
    schedulePoll(1600);
  }
}

async function loadResult(job) {
  try {
    const report = await api(`/api/jobs/${encodeURIComponent(state.jobId)}/result`);
    state.report = report;
    showResult(job, report);
  } catch (err) {
    if (err.status === 409) {
      await new Promise((resolve) => setTimeout(resolve, 600));
      try {
        const report = await api(`/api/jobs/${encodeURIComponent(state.jobId)}/result`);
        state.report = report;
        showResult(job, report);
        return;
      } catch (secondError) {
        showResultError(job, secondError);
        return;
      }
    }
    showResultError(job, err);
  }
}

async function cancelAnalysis() {
  if (!state.jobId || state.cancelling) return;
  state.cancelling = true;
  const button = $('#btn-cancel');
  button.disabled = true;
  button.textContent = '取消中…';
  try {
    await api(`/api/jobs/${encodeURIComponent(state.jobId)}/cancel`, { method: 'POST' });
    toast('已请求取消；正在保留已完成部分。');
    schedulePoll(400);
  } catch (err) {
    toast(err.message);
    button.disabled = false;
    button.textContent = '取消分析';
  } finally {
    state.cancelling = false;
  }
}

async function viewPartial() {
  if (!state.jobId) return;
  if (state.report) {
    showResult(state.job, state.report);
    return;
  }
  try {
    const job = state.job || await api(`/api/jobs/${encodeURIComponent(state.jobId)}`);
    await loadResult(job);
  } catch (err) {
    toast(err.message);
  }
}

async function retryJob(fileIds) {
  if (!state.jobId || state.retrying) return;
  state.retrying = true;
  try {
    const body = Array.isArray(fileIds) && fileIds.length ? { fileIds } : {};
    await api(`/api/jobs/${encodeURIComponent(state.jobId)}/retry`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    state.report = null;
    state.job = null;
    showProcessing();
    toast('已开始重试；服务端会重新解析并生成报告。');
    schedulePoll(300);
  } catch (err) {
    toast(err.message);
  } finally {
    state.retrying = false;
  }
}

/* ------------------------------ 结果页 ------------------------------ */

function renderNotice(job, report) {
  const element = $('#result-notice');
  const overview = report.overview || {};
  const parts = [`<strong>${escapeHtml(report.aiLabel || 'AI 生成，需核验')}</strong>`];
  if (report.demo) {
    parts.push('示例语料由服务端 pdfkit 生成并走真实解析；不是真实文献结论。');
  } else {
    parts.push('quote 均来自上传 PDF 的解析文本，并经过归一化子串校验。');
  }
  if (job.status === 'partial') parts.push(`${overview.failed} 个文件失败，结果为部分结果。`);
  if (job.status === 'cancelled') parts.push('分析已取消，仅展示已完成部分。');
  if (job.status === 'failed') parts.push('分析未完成，未生成研究缺口。');
  if (!overview.evidenceSufficient) parts.push(overview.evidenceNotice || '证据不足：未找到足够的已验证缺口。');
  if (overview.topicNotice) parts.push(overview.topicNotice);
  if (overview.directionNote) parts.push(overview.directionNote);
  element.innerHTML = parts.filter(Boolean).join(' · ');
  element.className = 'demo-banner '
    + (job.status === 'failed'
      ? 'banner-fail'
      : job.status === 'cancelled'
        ? 'banner-insufficient'
        : !overview.evidenceSufficient ? 'banner-insufficient' : 'banner-ai');
  element.hidden = false;
}

function showResult(job, report) {
  stopPolling();
  state.job = job;
  state.report = report;
  state.filters = { type: 'all', strength: 'all' };
  $('#filter-type').value = 'all';
  $('#filter-strength').value = 'all';
  showScreen('result');
  $('#result-content').hidden = false;
  const baseStatus = ({
    completed: '已完成',
    partial: '部分结果',
    failed: '未完成',
    cancelled: '已取消'
  })[job.status] || job.status;
  const overviewForStatus = report.overview || {};
  $('#result-status').textContent = job.status === 'failed'
    ? baseStatus
    : !overviewForStatus.evidenceSufficient
      ? (job.status === 'partial' ? '部分结果 · 证据不足' : '证据不足')
      : baseStatus;
  $('#result-direction').textContent = report.direction
    ? `研究方向：${report.direction}`
    : '研究方向：未填写（按全部文献分析）';
  renderNotice(job, report);

  const overview = report.overview || {};
  const noSuccess = overview.success === 0;
  const failedState = job.status === 'failed' || (noSuccess && job.status !== 'cancelled');
  $('#result-error').hidden = !failedState;
  if (failedState) {
    $('#result-error-text').textContent = overview.errorMessage
      || '全部文件未能解析。请检查文件格式（文本型 PDF）后重试或重新上传。';
  }
  const retryable = (report.failures || []).some((failure) => failure.retryable && !failure.skipped);
  $('#btn-error-retry').disabled = !retryable;
  $('#btn-error-retry').title = retryable ? '' : '没有可重试的失败文件';

  ['btn-copy-report', 'btn-print', 'btn-export-md'].forEach((id) => {
    const button = document.getElementById(id);
    button.disabled = noSuccess;
    button.title = noSuccess ? '当前没有可导出的报告' : '';
  });

  renderResult(report, job);
  switchTab(job.status === 'failed' || (noSuccess && job.status !== 'cancelled') ? 'failures' : 'gaps');
  saveJobId(job.jobId || state.jobId);
}

function showResultError(job, err) {
  showScreen('result');
  $('#result-status').textContent = '未完成';
  $('#result-direction').textContent = job && job.direction
    ? `研究方向：${job.direction}`
    : '研究方向：未填写（按全部文献分析）';
  const notice = $('#result-notice');
  notice.className = 'demo-banner banner-fail';
  notice.innerHTML = `<strong>无法获取报告</strong> · ${escapeHtml(err.message || '请稍后重试。')}`;
  notice.hidden = false;
  $('#result-content').hidden = true;
  $('#result-error').hidden = false;
  $('#result-error-text').textContent = err.message || '无法获取报告，请重试或重新上传。';
  $('#btn-error-retry').disabled = true;
  ['btn-copy-report', 'btn-print', 'btn-export-md'].forEach((id) => {
    document.getElementById(id).disabled = true;
  });
}

function renderResult(report, job) {
  const overview = report.overview || {};
  $('#stat-files').textContent = String(overview.files || 0);
  $('#stat-success').textContent = String(overview.success || 0);
  $('#stat-failed').textContent = String(overview.failed || 0);
  $('#stat-time').textContent = overview.durationText || '00:00';
  $('#stat-gaps').textContent = String(overview.gapCount || 0);
  $('#stat-topics').textContent = String(overview.topicCount || 0);
  $('#stat-evidence').textContent = String(overview.evidenceCount || 0);
  const strengths = overview.strengthCounts || { A: 0, B: 0, C: 0 };
  $('#stat-strength').textContent = (overview.evidenceCount || 0)
    ? `A×${strengths.A || 0} / B×${strengths.B || 0} / C×${strengths.C || 0}`
    : '—';

  $('#count-gaps').textContent = String((report.gaps || []).length);
  $('#count-topics').textContent = String((report.topics || []).length);
  $('#count-evidence').textContent = String((report.evidence || []).length);
  $('#count-failures').textContent = String((report.failures || []).length);

  const retryable = (report.failures || []).some((failure) => failure.retryable && !failure.skipped);
  $('#btn-retry-all').disabled = !retryable;
  $('#btn-retry-all').title = retryable ? '' : '没有可重试的失败文件';

  renderGaps(report, job);
  renderTopics(report, job);
  renderEvidence(report, job);
  renderFailures(report, job);
}

function emptyGapState(report, job) {
  const overview = report.overview || {};
  const status = job && job.status;
  let title = '证据不足';
  let text = overview.evidenceNotice || '没有找到可验证的研究缺口。';
  if (status === 'failed') {
    title = '分析未完成';
    text = overview.errorMessage || '全部文件未能解析，未生成研究缺口。';
  } else if (status === 'cancelled') {
    title = '分析已取消';
    text = '已保留解析完成的部分，但未生成研究缺口。';
  }
  return `<div class="gap-empty">
    <strong>${escapeHtml(title)}</strong>
    <p>${escapeHtml(text)}</p>
    <button class="btn btn-primary" type="button" data-action="back-upload">补充文献 / 重新分析</button>
  </div>`;
}

function renderGaps(report, job) {
  const list = $('#gap-list');
  const count = $('#gap-count');
  const gaps = report.gaps || [];
  if (!gaps.length) {
    list.innerHTML = emptyGapState(report, job);
    count.textContent = '0 条缺口';
    return;
  }

  const filtered = gaps.filter((gap) => {
    const typeOk = state.filters.type === 'all' || gap.type === state.filters.type;
    const strengthOk = state.filters.strength === 'all' || gap.strength === state.filters.strength;
    return typeOk && strengthOk;
  });
  count.textContent = `${filtered.length} 条缺口`;

  const notice = gaps.length < 5
    ? `<div class="gap-notice">证据不足：仅找到 ${gaps.length} 条已验证缺口（少于 5 条）。系统未硬凑结果；建议补充不同方法、人群或结论的文献。</div>`
    : '';

  if (!filtered.length) {
    list.innerHTML = `${notice}<div class="gap-empty">
      <strong>当前筛选没有结果</strong>
      <p>尝试清除筛选，查看全部缺口。</p>
      <button class="btn btn-outline" type="button" data-action="clear-filter">清除筛选</button>
    </div>`;
    return;
  }

  const cards = filtered.map((gap) => {
    const sources = (gap.sources || []).slice(0, 4);
    const more = Math.max(0, (gap.sources || []).length - sources.length);
    const sourceChips = sources.map((source) => (
      `<span class="source-chip" title="${escapeHtml(source.label)}">${escapeHtml(source.label)}</span>`
    )).join('') + (more ? `<span class="source-chip">+${more} 篇</span>` : '');
    return `
      <article class="gap-card gap-${String(gap.strength || 'C').toLowerCase()} ${gap.top ? 'is-top' : ''}">
        <div class="gap-head">
          <div class="gap-title-wrap">
            <div class="gap-rank">${gap.rank}</div>
            <div>
              <div class="gap-title">${escapeHtml(gap.title)}</div>
              <div class="gap-badges">
                ${gap.top ? '<span class="top-badge">Top 5</span>' : ''}
                <span class="type-badge ${typeClass(gap.type)}">${escapeHtml(gap.type)}</span>
                ${strengthBadge(gap.strength)}
                ${gap.singleSource ? '<span class="pill">单篇明确局限</span>' : ''}
              </div>
            </div>
          </div>
          <div class="gap-actions">
            <button class="btn btn-outline btn-sm" type="button" data-action="evidence" data-gap="${escapeHtml(gap.id)}">查看证据</button>
            <button class="btn btn-ghost btn-sm" type="button" data-action="copy-gap" data-gap="${escapeHtml(gap.id)}">复制摘要</button>
          </div>
        </div>
        <p class="gap-summary">${escapeHtml(gap.summary)}</p>
        <div class="gap-sources"><span>来源：</span>${sourceChips}</div>
        <div class="gap-meta">
          <span>来源文献 ${gap.sourceCount} 篇</span>
          <span>${(gap.evidenceIds || []).length} 条已验证证据</span>
          <span>类型：${escapeHtml(gap.type)}</span>
          ${gap.top ? '<span>排序：Top 5 高亮</span>' : ''}
        </div>
      </article>`;
  }).join('');

  list.innerHTML = notice + cards;
}

function renderTopics(report, job) {
  const list = $('#topic-list');
  const topics = report.topics || [];
  const gaps = report.gaps || [];
  if (!topics.length) {
    const message = gaps.length < 2
      ? '证据不足：不同缺口少于 2 条，未生成选题。系统不会在没有缺口依据时硬凑选题。'
      : '当前没有可展示的选题。';
    list.innerHTML = `<div class="panel-empty">
      <strong>暂无选题</strong>
      <p>${escapeHtml(message)}</p>
      <button class="btn btn-primary" type="button" data-action="back-upload">补充文献 / 重新分析</button>
    </div>`;
    return;
  }

  const gapTitle = new Map(gaps.map((gap) => [gap.id, gap.title]));
  list.innerHTML = topics.map((topic) => {
    const total = (topic.feasibility || []).reduce((sum, item) => sum + (Number(item.score) || 0), 0);
    const linked = (topic.linkedGapTitles || (topic.linkedGaps || []).map((id) => ({ id, title: gapTitle.get(id) || id })));
    const gapChips = linked.map((gap) => (
      `<span class="gap-chip" title="${escapeHtml(gap.title)}">${escapeHtml(gap.id)} · ${escapeHtml(gap.title)}</span>`
    )).join('');
    const dims = (topic.feasibility || []).map((item) => {
      const score = Math.max(0, Math.min(5, Number(item.score) || 0));
      return `
        <div class="dim" title="${escapeHtml(item.reason || '')}">
          <span>${escapeHtml(item.label)}</span>
          <div class="dim-bar"><div class="dim-fill" style="width:${score * 20}%"></div></div>
          <span class="dim-score">${score}/5</span>
        </div>`;
    }).join('');
    return `
      <article class="topic-card">
        <div class="topic-head">
          <div class="topic-title">${escapeHtml(topic.title)}</div>
          <span class="status-pill status-warn topic-status">${escapeHtml(topic.status || '待验证')}</span>
        </div>
        <div class="topic-gaps">${gapChips}</div>
        <div class="topic-question"><strong>研究问题：</strong>${escapeHtml(topic.researchQuestion)}</div>
        <div class="topic-section"><span class="label">价值 / 创新</span><p>${escapeHtml(topic.valueInnovation)}</p></div>
        <div class="topic-section"><span class="label">可行性（5 维）</span><div class="feasibility">${dims}</div><div class="feasibility-total">总分 ${total}/25 · 待验证</div></div>
        <div class="topic-section"><span class="label">数据 / 方法</span><p>${escapeHtml(topic.dataMethod)}</p></div>
        <div class="topic-section"><span class="label">理论框架</span><p>${escapeHtml(topic.theoryFramework)}</p></div>
        <div class="topic-actions"><button class="btn btn-outline btn-sm" type="button" data-topic="${escapeHtml(topic.id)}">复制选题</button></div>
      </article>`;
  }).join('');
}

function renderEvidence(report, job) {
  const body = $('#evidence-table-body');
  const evidence = report.evidence || [];
  const gaps = report.gaps || [];
  if (!evidence.length) {
    const message = job.status === 'failed'
      ? '分析未完成，没有已验证证据。'
      : job.status === 'cancelled'
        ? '分析已取消，没有生成证据。'
        : '当前没有已验证证据；未通过 quote 校验的候选不会进入报告。';
    body.innerHTML = `<tr><td colspan="7" class="muted">${escapeHtml(message)}</td></tr>`;
    return;
  }
  const gapTitle = new Map(gaps.map((gap) => [gap.id, gap.title]));
  body.innerHTML = evidence.map((item) => `
    <tr>
      <td>${escapeHtml(gapTitle.get(item.gapId) || item.gapId)}</td>
      <td>${escapeHtml(item.paperLabel)}</td>
      <td class="quote-cell">${escapeHtml(item.quote)}</td>
      <td class="locator">${escapeHtml(item.locator)}</td>
      <td>${strengthBadge(item.strength)}</td>
      <td class="verified">已验证</td>
      <td class="op-cell no-print">
        <button class="btn btn-ghost btn-sm" type="button" data-copy-e="${escapeHtml(item.id)}">复制</button>
        <button class="btn btn-ghost btn-sm" type="button" data-view-gap="${escapeHtml(item.gapId)}">上下文</button>
      </td>
    </tr>`).join('');
}

function renderFailures(report, job) {
  const list = $('#failure-list');
  const failures = report.failures || [];
  if (!failures.length) {
    list.innerHTML = '<div class="panel-empty"><strong>没有失败文件</strong><p>全部文件已成功解析，或失败文件已重试完成。</p></div>';
    return;
  }
  list.innerHTML = failures.map((failure) => {
    const skipped = Boolean(failure.skipped);
    const canRetry = Boolean(failure.retryable) && !skipped;
    return `
      <div class="failure-row ${skipped ? 'skipped' : ''}">
        <div class="failure-main">
          <div class="failure-name" title="${escapeHtml(failure.filename)}">${escapeHtml(failure.filename)}</div>
          <div class="failure-reason">${escapeHtml(failure.reason)}</div>
          <div class="failure-code">阶段：${escapeHtml(failureStageLabel(failure.stage))} · 代码：${escapeHtml(failure.code || '—')}</div>
        </div>
        <span class="status-pill ${skipped ? 'status-dup' : 'status-fail'}">${skipped ? '已跳过' : '失败'}</span>
        <div class="failure-actions no-print">
          ${canRetry ? `<button class="btn btn-outline btn-sm" type="button" data-retry-file="${escapeHtml(failure.fileId)}">重试</button>` : ''}
        </div>
      </div>`;
  }).join('');
}

/* ------------------------------ 抽屉 / 弹窗 ------------------------------ */

function openDrawer(gapId) {
  if (!state.report) return;
  const gap = (state.report.gaps || []).find((item) => item.id === gapId);
  if (!gap) return;
  const evidence = (state.report.evidence || []).filter((item) => item.gapId === gapId);
  state.currentGapId = gapId;
  $('#drawer-title').textContent = gap.title;
  $('#drawer-meta').textContent = `${gap.type} · 证据强度 ${gap.strength} · ${gap.sourceCount} 篇来源${gap.singleSource ? ' · 单篇明确局限' : ''}`;
  $('#drawer-body').innerHTML = evidence.length ? evidence.map((item) => `
    <div class="evidence-block">
      <div class="evidence-block-head">
        <span class="evidence-source">${escapeHtml(item.paperLabel)}</span>
        ${strengthBadge(item.strength)}
      </div>
      <blockquote class="quote">${escapeHtml(item.quote)}</blockquote>
      <div class="evidence-meta">
        <span>位置：${escapeHtml(item.locator)}</span>
        <span class="verified">已验证</span>
        <span>${item.sourceType === 'finding' ? '结论 / 发现' : '局限 / 未来方向'}</span>
      </div>
      ${item.context ? `<div class="evidence-context"><span class="label">上下文</span>${escapeHtml(item.context)}</div>` : ''}
      <div class="evidence-actions">
        <button class="btn btn-ghost btn-sm" type="button" data-copy-e="${escapeHtml(item.id)}">复制引用</button>
      </div>
    </div>`).join('') : '<div class="panel-empty"><strong>证据不足</strong><p>该缺口没有已验证证据，不应进入报告。</p></div>';
  $('#drawer-overlay').hidden = false;
  $('#drawer').classList.add('open');
  $('#drawer').setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  $('#drawer-close').focus();
}

function closeDrawer() {
  $('#drawer').classList.remove('open');
  $('#drawer').setAttribute('aria-hidden', 'true');
  $('#drawer-overlay').hidden = true;
  document.body.style.overflow = '';
}

function openPrivacy() {
  $('#modal-privacy').hidden = false;
  document.body.style.overflow = 'hidden';
  $('#modal-privacy-close').focus();
}

function closePrivacy() {
  $('#modal-privacy').hidden = true;
  document.body.style.overflow = '';
}

/* ------------------------------ 复制 / 导出 ------------------------------ */

async function copyText(text, message = '已复制') {
  try {
    await navigator.clipboard.writeText(text);
    toast(message);
  } catch (err) {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try {
      document.execCommand('copy');
      toast(message);
    } catch (copyError) {
      toast('复制失败，请手动选择文本。');
    }
    area.remove();
  }
}

function gapEvidenceText(gap) {
  const evidence = (state.report.evidence || []).filter((item) => item.gapId === gap.id);
  return [
    `【${gap.type} · 证据强度 ${gap.strength}】${gap.title}`,
    gap.summary,
    '',
    ...evidence.map((item) => `- ${item.paperLabel}｜${item.locator}\n  “${item.quote}”`),
    '',
    '注：AI 生成，需核验。'
  ].join('\n');
}

function copyGap(gapId) {
  const gap = (state.report && state.report.gaps || []).find((item) => item.id === gapId);
  if (!gap) return;
  copyText(gapEvidenceText(gap), '缺口摘要与证据已复制');
}

function copyTopic(topicId) {
  const topic = (state.report && state.report.topics || []).find((item) => item.id === topicId);
  if (!topic) return;
  const total = (topic.feasibility || []).reduce((sum, item) => sum + (Number(item.score) || 0), 0);
  const text = [
    `【选题建议 · ${topic.status}】${topic.title}`,
    `研究问题：${topic.researchQuestion}`,
    `价值 / 创新：${topic.valueInnovation}`,
    `可行性：${(topic.feasibility || []).map((item) => `${item.label} ${item.score}/5`).join('；')}（总分 ${total}/25）`,
    `数据 / 方法：${topic.dataMethod}`,
    `理论框架：${topic.theoryFramework}`,
    `关联缺口：${(topic.linkedGaps || []).join(', ')}`,
    '注：AI 生成，需核验。'
  ].join('\n');
  copyText(text, '选题建议已复制');
}

function copyEvidenceById(evidenceId) {
  const item = (state.report && state.report.evidence || []).find((evidence) => evidence.id === evidenceId);
  if (!item) return;
  copyText(`“${item.quote}”\n—— ${item.paperLabel}，${item.locator}\n（AI 生成，需核验）`, '引用已复制');
}

function copyAllGapEvidence() {
  const gap = (state.report && state.report.gaps || []).find((item) => item.id === state.currentGapId);
  if (!gap) return;
  const evidence = (state.report.evidence || []).filter((item) => item.gapId === gap.id);
  const text = [
    `【${gap.title}】`,
    ...evidence.map((item) => `- ${item.paperLabel}｜${item.locator}\n  “${item.quote}”`),
    '注：AI 生成，需核验。'
  ].join('\n');
  copyText(text, '该缺口的全部证据已复制');
}

function buildReportText(report) {
  const overview = report.overview || {};
  const gaps = report.gaps || [];
  const topics = report.topics || [];
  const failures = report.failures || [];
  const lines = [
    '缺口挖掘助手 · 研究缺口报告',
    'AI 生成，需核验',
    `研究方向：${report.direction || '未填写（按全部文献分析）'}`,
    `文献：${overview.files || 0} 篇；成功 ${overview.success || 0}；失败 ${overview.failed || 0}；跳过 ${overview.skipped || 0}；页数 ${overview.pages || 0}`,
    `处理时长：${overview.durationText || '—'}`,
    `缺口：${overview.gapCount || 0} 条；选题：${overview.topicCount || 0} 条；已验证证据：${overview.evidenceCount || 0} 条`,
    `证据状态：${overview.evidenceSufficient ? '已达到 ≥5 条门槛' : '证据不足'}`,
    ''
  ];
  if (report.demo) lines.push('说明：示例语料由服务端生成，仅用于演示真实解析流程，不是真实文献结论。');
  else lines.push('说明：quote 均来自上传 PDF 的解析文本，并经过空白 / 标点归一化后的子串校验。');
  if (!overview.evidenceSufficient) lines.push(overview.evidenceNotice || '证据不足。');
  if (overview.directionNote) lines.push(overview.directionNote);
  if (overview.errorMessage) lines.push(`错误：${overview.errorMessage}`);
  lines.push('', '一、研究缺口');
  if (!gaps.length) lines.push('未生成缺口：证据不足或分析未完成。');
  gaps.forEach((gap) => {
    lines.push(`${gap.rank}. 【${gap.type} · 证据强度 ${gap.strength}】${gap.title}`);
    lines.push(`   ${gap.summary}`);
    lines.push(`   来源文献：${gap.sourceCount} 篇`);
    (report.evidence || []).filter((item) => item.gapId === gap.id).forEach((item) => {
      lines.push(`   证据：${item.paperLabel}｜${item.locator}`);
      lines.push(`   “${item.quote}”`);
    });
    lines.push('');
  });
  lines.push('二、选题建议');
  if (!topics.length) lines.push('未生成选题：证据不足或分析未完成。');
  topics.forEach((topic) => {
    const total = (topic.feasibility || []).reduce((sum, item) => sum + (Number(item.score) || 0), 0);
    lines.push(`【${topic.status}】${topic.title}`);
    lines.push(`研究问题：${topic.researchQuestion}`);
    lines.push(`价值 / 创新：${topic.valueInnovation}`);
    lines.push(`可行性：${(topic.feasibility || []).map((item) => `${item.label} ${item.score}/5`).join('；')}（总分 ${total}/25）`);
    lines.push(`数据 / 方法：${topic.dataMethod}`);
    lines.push(`理论框架：${topic.theoryFramework}`);
    lines.push(`关联缺口：${(topic.linkedGaps || []).join(', ')}`);
    lines.push('');
  });
  lines.push('三、证据附录');
  if (!(report.evidence || []).length) lines.push('没有已验证证据。');
  (report.evidence || []).forEach((item) => {
    lines.push(`- [${item.id}] 缺口 ${item.gapId}｜${item.paperLabel}｜${item.locator}｜强度 ${item.strength}｜已验证`);
    lines.push(`  “${item.quote}”`);
  });
  lines.push('', '四、失败清单');
  if (!failures.length) lines.push('没有失败或跳过文件。');
  failures.forEach((failure) => {
    lines.push(`- ${failure.filename}｜${failureStageLabel(failure.stage)}｜${failure.code}｜${failure.reason}${failure.skipped ? '（已跳过）' : ''}`);
  });
  lines.push('', report.citationNotice || '所有 quote 均来自上传 PDF 解析文本，未匹配候选已丢弃。');
  lines.push('注：AI 生成，需核验；不替代研究者判断。');
  return lines.join('\n');
}

function buildMarkdown(report) {
  const overview = report.overview || {};
  const lines = [
    '# 缺口挖掘助手 · 研究缺口报告',
    '',
    '> AI 生成，需核验。',
    '',
    `- 研究方向：${report.direction || '未填写（按全部文献分析）'}`,
    `- 文献：${overview.files || 0} 篇；成功 ${overview.success || 0}；失败 ${overview.failed || 0}；跳过 ${overview.skipped || 0}；页数 ${overview.pages || 0}`,
    `- 处理时长：${overview.durationText || '—'}`,
    `- 缺口：${overview.gapCount || 0} 条；选题：${overview.topicCount || 0} 条；已验证证据：${overview.evidenceCount || 0} 条`,
    `- 证据状态：${overview.evidenceSufficient ? '已达到 ≥5 条门槛' : '证据不足'}`,
    ''
  ];
  if (report.demo) lines.push('> 示例语料由服务端生成，仅用于演示真实解析流程，不是真实文献结论。', '');
  if (!overview.evidenceSufficient) lines.push(`> ${overview.evidenceNotice || '证据不足。'}`, '');
  if (overview.errorMessage) lines.push(`> 错误：${overview.errorMessage}`, '');
  lines.push('## 一、研究缺口', '');
  if (!(report.gaps || []).length) lines.push('未生成缺口：证据不足或分析未完成。', '');
  (report.gaps || []).forEach((gap) => {
    lines.push(`### ${gap.rank}. ${gap.title}`, '');
    lines.push(`- 类型：${gap.type}`);
    lines.push(`- 证据强度：${gap.strength}`);
    lines.push(`- 摘要：${gap.summary}`);
    lines.push(`- 来源文献：${gap.sourceCount} 篇`, '');
    (report.evidence || []).filter((item) => item.gapId === gap.id).forEach((item) => {
      lines.push(`> “${item.quote}”`, `> — ${item.paperLabel}，${item.locator}`, '');
    });
  });
  lines.push('## 二、选题建议', '');
  if (!(report.topics || []).length) lines.push('未生成选题：证据不足或分析未完成。', '');
  (report.topics || []).forEach((topic) => {
    const total = (topic.feasibility || []).reduce((sum, item) => sum + (Number(item.score) || 0), 0);
    lines.push(`### ${topic.title}`, '');
    lines.push(`- 状态：${topic.status}`);
    lines.push(`- 研究问题：${topic.researchQuestion}`);
    lines.push(`- 价值 / 创新：${topic.valueInnovation}`);
    lines.push(`- 可行性：${(topic.feasibility || []).map((item) => `${item.label} ${item.score}/5`).join('；')}（总分 ${total}/25）`);
    lines.push(`- 数据 / 方法：${topic.dataMethod}`);
    lines.push(`- 理论框架：${topic.theoryFramework}`);
    lines.push(`- 关联缺口：${(topic.linkedGaps || []).join(', ')}`, '');
  });
  lines.push('## 三、证据附录', '');
  if (!(report.evidence || []).length) lines.push('没有已验证证据。', '');
  (report.evidence || []).forEach((item) => {
    lines.push(`- [${item.id}] 缺口 ${item.gapId}｜${item.paperLabel}｜${item.locator}｜强度 ${item.strength}`);
    lines.push(`  > “${item.quote}”`);
  });
  lines.push('', '## 四、失败清单', '');
  if (!(report.failures || []).length) lines.push('没有失败或跳过文件。', '');
  (report.failures || []).forEach((failure) => {
    lines.push(`- ${failure.filename}｜${failureStageLabel(failure.stage)}｜${failure.code}｜${failure.reason}${failure.skipped ? '（已跳过）' : ''}`);
  });
  lines.push('', '---', '', report.citationNotice || '', '注：AI 生成，需核验；不替代研究者判断。');
  return lines.join('\n');
}

function copyReport() {
  if (!state.report) return;
  copyText(buildReportText(state.report), '报告全文已复制');
}

function exportMarkdown() {
  if (!state.report) return;
  const blob = new Blob([buildMarkdown(state.report)], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  const date = new Date().toISOString().slice(0, 10);
  anchor.href = url;
  anchor.download = `缺口分析报告_${date}.md`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  toast('Markdown 已导出');
}

/* ------------------------------ 导航 / 删除 ------------------------------ */

function switchTab(tab) {
  state.activeTab = tab;
  $$('.tab').forEach((button) => {
    const active = button.dataset.tab === tab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  $$('.tab-panel').forEach((panel) => panel.classList.toggle('active', panel.id === `panel-${tab}`));
}

function resetFilters() {
  state.filters = { type: 'all', strength: 'all' };
  $('#filter-type').value = 'all';
  $('#filter-strength').value = 'all';
  if (state.report) renderGaps(state.report, state.job || {});
}

async function deleteRemoteJob(silent = true) {
  if (!state.jobId) return true;
  try {
    await api(`/api/jobs/${encodeURIComponent(state.jobId)}`, { method: 'DELETE' });
    return true;
  } catch (err) {
    if (err.status === 404) return true;
    if (!silent) toast(`删除失败：${err.message}`);
    return false;
  }
}

async function resetToUpload({ clearFiles = true, deleteRemote = true, silent = true } = {}) {
  stopPolling();
  if (deleteRemote && state.jobId) {
    await deleteRemoteJob(true);
  }
  state.jobId = null;
  state.job = null;
  state.report = null;
  state.pollFailures = 0;
  state.cancelling = false;
  clearStoredJobId();

  if (clearFiles) {
    state.files = [];
    state.mode = 'user';
    $('#direction-input').value = '';
    $('#privacy-check').checked = false;
  }
  state.filters = { type: 'all', strength: 'all' };
  $('#filter-type').value = 'all';
  $('#filter-strength').value = 'all';
  setUploadError('');
  $('#cancel-panel').hidden = true;
  $('#result-error').hidden = true;
  $('#result-notice').hidden = true;
  $('#result-content').hidden = false;
  $('#btn-start').disabled = false;
  $('#btn-start').textContent = '开始分析';
  renderFileList();
  updateSummary();
  renderPlaceholderSteps();
  setProgress(0, null);
  closeDrawer();
  closePrivacy();
  showScreen('upload');
  if (!silent) toast('已返回上传');
}

async function deleteSessionData() {
  if (!state.jobId) {
    toast('当前没有可删除的会话数据。');
    return;
  }
  try {
    await api(`/api/jobs/${encodeURIComponent(state.jobId)}`, { method: 'DELETE' });
  } catch (err) {
    if (err.status !== 404) {
      toast(`删除失败：${err.message}`);
      return;
    }
  }
  clearStoredJobId();
  state.jobId = null;
  await resetToUpload({ clearFiles: true, deleteRemote: false, silent: true });
  toast('本次会话数据已删除。');
}

/* ------------------------------ 会话恢复 ------------------------------ */

async function restoreJob() {
  const saved = readJobId();
  if (!saved) return;
  state.jobId = saved;
  try {
    const job = await api(`/api/jobs/${encodeURIComponent(saved)}`);
    state.job = job;
    state.pollFailures = 0;
    if (isTerminalStatus(job.status)) {
      renderProcessing(job);
      await loadResult(job);
    } else {
      showProcessing();
      renderProcessing(job);
      schedulePoll(300);
      toast('已恢复上次分析进度。');
    }
  } catch (err) {
    if (err.status === 404) {
      clearStoredJobId();
      state.jobId = null;
      state.job = null;
    } else {
      toast(`恢复会话失败：${err.message}`);
    }
  }
}

async function checkHealth() {
  try {
    await api('/api/health');
  } catch (err) {
    setUploadError('无法连接分析服务。请确认已在 06-MVP 目录运行 npm start，并访问 http://localhost:3000。');
  }
}

/* ------------------------------ 事件绑定 ------------------------------ */

function bindEvents() {
  $('#btn-privacy').addEventListener('click', openPrivacy);
  $('#modal-privacy-close').addEventListener('click', closePrivacy);
  $('#modal-privacy-ok').addEventListener('click', closePrivacy);
  $('#btn-delete-session').addEventListener('click', deleteSessionData);
  $('#modal-privacy').addEventListener('click', (event) => {
    if (event.target === $('#modal-privacy')) closePrivacy();
  });

  $('#btn-pick').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', (event) => {
    addFiles(event.target.files);
    event.target.value = '';
  });

  const dropzone = $('#dropzone');
  dropzone.addEventListener('click', (event) => {
    if (event.target.closest('button')) return;
    $('#file-input').click();
  });
  dropzone.addEventListener('keydown', (event) => {
    if (event.target !== dropzone) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      $('#file-input').click();
    }
  });
  ['dragenter', 'dragover'].forEach((eventName) => {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropzone.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach((eventName) => {
    dropzone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropzone.classList.remove('dragover');
    });
  });
  dropzone.addEventListener('drop', (event) => {
    if (event.dataTransfer && event.dataTransfer.files) addFiles(event.dataTransfer.files);
  });

  $('#file-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-remove]');
    if (!button) return;
    state.files = state.files.filter((file) => file.id !== button.dataset.remove);
    if (!state.files.length) state.mode = 'user';
    renderFileList();
    updateSummary();
  });

  $('#btn-clear-files').addEventListener('click', clearFiles);
  $('#btn-sample-normal').addEventListener('click', () => startDemo('normal'));
  $('#btn-sample-normal-side').addEventListener('click', () => startDemo('normal'));
  $('#btn-sample-sparse').addEventListener('click', () => startDemo('sparse'));
  $('#btn-sample-allfail').addEventListener('click', () => startDemo('allfail'));
  $('#btn-start').addEventListener('click', startUpload);
  $('#btn-cancel').addEventListener('click', cancelAnalysis);
  $('#btn-cancel-back').addEventListener('click', () => resetToUpload({ clearFiles: false }));
  $('#btn-cancel-view').addEventListener('click', viewPartial);

  $('#btn-new').addEventListener('click', () => resetToUpload({ clearFiles: true }));
  $('#btn-copy-report').addEventListener('click', copyReport);
  $('#btn-print').addEventListener('click', () => {
    closeDrawer();
    closePrivacy();
    window.print();
  });
  $('#btn-export-md').addEventListener('click', exportMarkdown);
  $('#btn-error-upload').addEventListener('click', () => resetToUpload({ clearFiles: true }));
  $('#btn-error-retry').addEventListener('click', () => retryJob());

  $$('.tab').forEach((button) => button.addEventListener('click', () => switchTab(button.dataset.tab)));
  $('#filter-type').addEventListener('change', (event) => {
    state.filters.type = event.target.value;
    if (state.report) renderGaps(state.report, state.job || {});
  });
  $('#filter-strength').addEventListener('change', (event) => {
    state.filters.strength = event.target.value;
    if (state.report) renderGaps(state.report, state.job || {});
  });
  $('#btn-clear-filter').addEventListener('click', resetFilters);

  $('#gap-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'evidence') openDrawer(button.dataset.gap);
    else if (action === 'copy-gap') copyGap(button.dataset.gap);
    else if (action === 'clear-filter') resetFilters();
    else if (action === 'back-upload') resetToUpload({ clearFiles: false });
  });

  $('#topic-list').addEventListener('click', (event) => {
    const copyButton = event.target.closest('[data-topic]');
    if (copyButton) copyTopic(copyButton.dataset.topic);
    const backButton = event.target.closest('[data-action="back-upload"]');
    if (backButton) resetToUpload({ clearFiles: false });
  });

  $('#evidence-table-body').addEventListener('click', (event) => {
    const copyButton = event.target.closest('[data-copy-e]');
    if (copyButton) copyEvidenceById(copyButton.dataset.copyE);
    const viewButton = event.target.closest('[data-view-gap]');
    if (viewButton) openDrawer(viewButton.dataset.viewGap);
  });

  $('#failure-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-retry-file]');
    if (button) retryJob([button.dataset.retryFile]);
  });
  $('#btn-retry-all').addEventListener('click', () => retryJob());

  $('#drawer-close').addEventListener('click', closeDrawer);
  $('#btn-drawer-done').addEventListener('click', closeDrawer);
  $('#drawer-overlay').addEventListener('click', closeDrawer);
  $('#btn-copy-all-evidence').addEventListener('click', copyAllGapEvidence);
  $('#drawer-body').addEventListener('click', (event) => {
    const button = event.target.closest('[data-copy-e]');
    if (button) copyEvidenceById(button.dataset.copyE);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if ($('#drawer').classList.contains('open')) closeDrawer();
    else if (!$('#modal-privacy').hidden) closePrivacy();
  });
}

function init() {
  bindEvents();
  renderFileList();
  updateSummary();
  renderPlaceholderSteps();
  setProgress(0, null);
  showScreen('upload');
  checkHealth();
  restoreJob();
}

init();
