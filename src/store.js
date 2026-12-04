'use strict';

/**
 * 内存会话存储与临时文件目录管理。
 * - 无账号、无数据库；每个分析任务一个 job。
 * - 结果只存在内存，TTL 24 小时。
 * - 上传文件保存在 tmp/jobs/<jobId>/，删除任务时一并删除。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TTL_MS = 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
const TMP_ROOT = path.join(__dirname, '..', 'tmp');
const JOBS_ROOT = path.join(TMP_ROOT, 'jobs');
const STAGING_ROOT = path.join(TMP_ROOT, 'staging');

for (const dir of [TMP_ROOT, JOBS_ROOT, STAGING_ROOT]) {
  fs.mkdirSync(dir, { recursive: true });
}

const jobs = new Map();
const TERMINAL_STATUSES = new Set(['completed', 'partial', 'failed', 'cancelled']);

const BASE_STEPS = [
  { key: 'validating', label: '校验文件' },
  { key: 'parsing', label: '解析 PDF' },
  { key: 'extracting', label: '单篇抽取' },
  { key: 'analyzing', label: '缺口识别' },
  { key: 'verifying', label: '证据验证' },
  { key: 'generating', label: '选题生成' }
];

const STAGE_LABELS = {
  queued: '等待开始',
  generating_corpus: '生成示例语料',
  validating: '校验文件',
  parsing: '解析 PDF',
  extracting: '单篇抽取',
  analyzing: '缺口识别',
  verifying: '证据验证',
  generating: '选题生成',
  completed: '已完成',
  cancelled: '已取消',
  failed: '分析失败'
};

function stepDefs(mode) {
  return mode === 'demo'
    ? [{ key: 'generating_corpus', label: '生成示例语料' }, ...BASE_STEPS]
    : BASE_STEPS.map((step) => ({ ...step }));
}

function createJob({ mode, demoMode = null, direction = '', files = [] }) {
  const id = crypto.randomUUID();
  const now = Date.now();
  const dir = path.join(JOBS_ROOT, id);
  fs.mkdirSync(dir, { recursive: true });

  const job = {
    id,
    mode,
    demoMode,
    direction,
    status: 'queued',
    stage: 'queued',
    progress: 0,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
    expiresAt: now + TTL_MS,
    stepDefs: stepDefs(mode),
    files,
    failures: [],
    papers: [],
    result: null,
    error: null,
    cancelRequested: false,
    cancelled: false,
    failedStage: null,
    runCount: 0,
    internal: {
      dir,
      parsed: [],
      analysis: null,
      topics: []
    }
  };

  jobs.set(id, job);
  return job;
}

function getJob(id) {
  if (!id) return null;
  const job = jobs.get(String(id));
  if (!job) return null;
  if (Date.now() > job.expiresAt) {
    deleteJob(job.id);
    return null;
  }
  return job;
}

function deleteJob(id) {
  const job = jobs.get(String(id));
  if (!job) return false;
  jobs.delete(String(id));
  try {
    fs.rmSync(job.internal.dir, { recursive: true, force: true, maxRetries: 2 });
  } catch (err) {
    // 临时目录删除失败不影响内存数据清理；不记录文件内容。
  }
  return true;
}

function isTerminal(status) {
  return TERMINAL_STATUSES.has(status);
}

function getJobCount() {
  return jobs.size;
}

function computeSteps(job) {
  const defs = job.stepDefs || stepDefs(job.mode);
  const activeIndex = defs.findIndex((step) => step.key === job.stage);
  return defs.map((step, index) => {
    let state = 'pending';
    if (job.status === 'completed' || job.status === 'partial') {
      state = 'done';
    } else if (job.status === 'failed') {
      if (activeIndex === -1 || index < activeIndex) state = 'done';
      else if (index === activeIndex) state = 'failed';
    } else if (job.status === 'cancelled') {
      if (activeIndex === -1 || index < activeIndex) state = 'done';
      else if (index === activeIndex) state = 'cancelled';
    } else if (activeIndex === -1) {
      state = 'pending';
    } else if (index < activeIndex) {
      state = 'done';
    } else if (index === activeIndex) {
      state = 'active';
    }
    return { key: step.key, label: step.label, state };
  });
}

function computeEtaSeconds(job) {
  if (job.status !== 'processing' && job.status !== 'queued') return null;
  if (!job.startedAt || job.progress <= 3) return null;
  const elapsedMs = Date.now() - job.startedAt;
  const estimatedTotal = elapsedMs / (job.progress / 100);
  const remaining = Math.max(0, Math.round((estimatedTotal - elapsedMs) / 1000));
  return Math.min(remaining, 30 * 60);
}

function serializeJob(job) {
  const files = (job.files || []).map((file) => ({
    id: file.id,
    name: file.name,
    size: file.size,
    status: file.status,
    failureCode: file.failureCode || null,
    failureReason: file.failureReason || null,
    failureStage: file.failureStage || null,
    pages: file.pages == null ? null : file.pages,
    retryable: Boolean(file.retryable)
  }));

  const counts = {
    total: files.length,
    success: files.filter((f) => f.status === 'success').length,
    failed: files.filter((f) => f.status === 'failed').length,
    skipped: files.filter((f) => f.status === 'skipped').length,
    pending: files.filter((f) => f.status === 'pending').length,
    processing: files.filter((f) => f.status === 'parsing').length
  };

  const elapsedMs = (job.finishedAt || Date.now()) - (job.startedAt || job.createdAt);

  return {
    jobId: job.id,
    mode: job.mode,
    demoMode: job.demoMode,
    direction: job.direction || '',
    status: job.status,
    stage: job.stage,
    stageLabel: STAGE_LABELS[job.stage] || job.stage,
    progress: Math.max(0, Math.min(100, Math.round(job.progress || 0))),
    steps: computeSteps(job),
    files,
    counts,
    etaSeconds: computeEtaSeconds(job),
    elapsedMs: Math.max(0, elapsedMs),
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    expiresAt: job.expiresAt,
    cancelRequested: Boolean(job.cancelRequested),
    cancelled: Boolean(job.cancelled),
    error: job.error || null,
    resultReady: Boolean(job.result) && isTerminal(job.status),
    retryableFiles: files.filter((f) => f.status === 'failed' && f.retryable).length,
    runCount: job.runCount || 0
  };
}

function startCleanupTimer() {
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [id, job] of jobs.entries()) {
      if (now > job.expiresAt) deleteJob(id);
    }
  }, CLEANUP_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
}

startCleanupTimer();

module.exports = {
  TTL_MS,
  TMP_ROOT,
  JOBS_ROOT,
  STAGING_ROOT,
  createJob,
  getJob,
  deleteJob,
  isTerminal,
  getJobCount,
  serializeJob,
  stepDefs
};
