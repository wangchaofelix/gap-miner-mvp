'use strict';

/**
 * 缺口挖掘助手 MVP 服务端。
 * Node.js + Express + Multer + pdf-parse；规则引擎离线分析；无外部 API。
 */

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const crypto = require('crypto');

const {
  createJob,
  getJob,
  deleteJob,
  isTerminal,
  getJobCount,
  serializeJob,
  STAGING_ROOT
} = require('./src/store');
const { parsePdfBuffer, buildDocumentModel } = require('./src/pdf');
const { extractPaper } = require('./src/extract');
const { analyzeGaps } = require('./src/gaps');
const { generateTopics } = require('./src/topics');
const { generateDemoCorpus, DEMO_DIRECTION } = require('./src/demo');

const PORT = Number(process.env.PORT || 3000);
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;
const MAX_FILES = 100;
const MAX_PAGES = 300;
const MIN_TEXT_CHARS = 40;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX = Number(process.env.RATE_LIMIT_MAX || 60);

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: false, limit: '256kb' }));
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    if (!req.path.startsWith('/api')) return;
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.path} ${res.statusCode} ${Date.now() - start}ms`);
  });
  next();
});

const rateBuckets = new Map();
function rateLimit(req, res, next) {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    bucket = { start: now, count: 0 };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  res.setHeader('X-RateLimit-Limit', String(RATE_MAX));
  res.setHeader('X-RateLimit-Remaining', String(Math.max(0, RATE_MAX - bucket.count)));
  if (bucket.count > RATE_MAX) {
    res.setHeader('Retry-After', String(Math.ceil((RATE_WINDOW_MS - (now - bucket.start)) / 1000)));
    return res.status(429).json({ error: '请求过于频繁，请稍后再试（每 IP 10 分钟限次）', code: 'RATE_LIMITED' });
  }
  next();
}
const rateCleanup = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets.entries()) {
    if (now - bucket.start > RATE_WINDOW_MS * 2) rateBuckets.delete(key);
  }
}, RATE_WINDOW_MS);
if (typeof rateCleanup.unref === 'function') rateCleanup.unref();

function sanitizeFilename(name) {
  const base = path.basename(String(name || 'file.pdf'));
  const cleaned = base
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim() || 'file.pdf';
  const ext = path.extname(cleaned).slice(0, 12);
  const stem = ext ? cleaned.slice(0, -ext.length) : cleaned;
  const maxStem = Math.max(1, 180 - ext.length);
  return `${stem.slice(0, maxStem)}${ext}`;
}

function decodeOriginalName(name) {
  const raw = String(name || '');
  if (!raw) return raw;
  if (/[一-鿿]/.test(raw)) return raw;
  if (/[\u0080-ÿ]/.test(raw)) {
    try {
      const decoded = Buffer.from(raw, 'latin1').toString('utf8');
      if (decoded && !decoded.includes('�')) return decoded;
    } catch (err) {
      // 保留原始文件名。
    }
  }
  return raw;
}

function cleanupStaging(req) {
  if (!req || !req._stagingDir) return;
  try {
    fs.rmSync(req._stagingDir, { recursive: true, force: true, maxRetries: 2 });
  } catch (err) {
    // 临时目录清理失败不影响请求结果。
  }
  req._stagingDir = null;
}

const upload = multer({
  storage: multer.diskStorage({
    destination(req, file, cb) {
      try {
        if (!req._stagingDir) {
          req._stagingDir = path.join(STAGING_ROOT, crypto.randomUUID());
          fs.mkdirSync(req._stagingDir, { recursive: true });
        }
        cb(null, req._stagingDir);
      } catch (err) {
        cb(err);
      }
    },
    filename(req, file, cb) {
      // 磁盘文件名只用随机短名，原始文件名另存于 job.files[].name，避免 Windows 路径过长。
      cb(null, `${Date.now()}_${crypto.randomBytes(6).toString('hex')}.pdf`);
    }
  }),
  limits: {
    files: 110,
    fileSize: 260 * 1024 * 1024,
    fields: 20,
    fieldSize: 200 * 1024
  }
}).any();

function uploadMiddleware(req, res, next) {
  upload(req, res, (err) => {
    if (!err) return next();
    cleanupStaging(req);
    let message = '上传失败，请重试';
    if (err.code === 'LIMIT_FILE_SIZE') message = '单个文件超过上传上限 260MB；请检查文件大小';
    else if (err.code === 'LIMIT_FILE_COUNT') message = '文件数量超过上限；单次最多 100 个文件';
    else if (err.code === 'LIMIT_FIELD_VALUE') message = '表单字段过长';
    return res.status(400).json({ error: message, code: err.code || 'UPLOAD_ERROR' });
  });
}

async function moveFile(source, target) {
  try {
    await fsp.rename(source, target);
  } catch (err) {
    if (err && (err.code === 'EXDEV' || err.code === 'EPERM')) {
      await fsp.copyFile(source, target);
      await fsp.unlink(source);
      return;
    }
    throw err;
  }
}

function failFile(job, file, stage, code, reason, retryable, skipped = false) {
  file.status = skipped ? 'skipped' : 'failed';
  file.failureCode = code;
  file.failureReason = reason;
  file.failureStage = stage;
  file.retryable = Boolean(retryable);
  job.failures = job.failures.filter((item) => item.fileId !== file.id);
  job.failures.push({
    fileId: file.id,
    filename: file.name,
    stage,
    code,
    reason,
    retryable: Boolean(retryable),
    skipped: Boolean(skipped)
  });
}

function setStage(job, stage, progress) {
  job.stage = stage;
  job.progress = Math.max(job.progress || 0, Math.min(100, Math.round(progress)));
  job.updatedAt = Date.now();
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

class CancelError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'CancelError';
  }
}

function checkCancel(job) {
  if (job.deleted || job.cancelRequested || job.cancelled) throw new CancelError();
}

async function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function validateAndParseFile(job, file, index, context) {
  if (index >= MAX_FILES) {
    return {
      ok: false,
      stage: 'validating',
      code: 'TOO_MANY_FILES',
      reason: '超过单次 100 个文件限制，未处理',
      retryable: false
    };
  }
  if (!file.size || file.size === 0) {
    return {
      ok: false,
      stage: 'validating',
      code: 'ZERO_BYTE',
      reason: '零字节文件，无法解析',
      retryable: true
    };
  }
  if (file.size > MAX_FILE_BYTES) {
    return {
      ok: false,
      stage: 'validating',
      code: 'TOO_LARGE',
      reason: '超过单文件 50MB 限制',
      retryable: true
    };
  }
  if (!/\.pdf$/i.test(file.name)) {
    return {
      ok: false,
      stage: 'validating',
      code: 'NOT_PDF',
      reason: '仅支持 .pdf 文件',
      retryable: true
    };
  }
  if (context.totalBytes + file.size > MAX_TOTAL_BYTES) {
    return {
      ok: false,
      stage: 'validating',
      code: 'BATCH_TOO_LARGE',
      reason: '超过单次 200MB 总大小限制；该文件未处理',
      retryable: true
    };
  }

  let handle;
  try {
    handle = await fsp.open(file.storedPath, 'r');
    const buffer = Buffer.alloc(1024);
    const { bytesRead } = await handle.read(buffer, 0, 1024, 0);
    const head = buffer.subarray(0, bytesRead);
    if (!head.includes(Buffer.from('%PDF-'))) {
      return {
        ok: false,
        stage: 'validating',
        code: 'NOT_PDF',
        reason: '文件头不是 PDF，可能为伪装文件',
        retryable: true
      };
    }
  } catch (err) {
    return {
      ok: false,
      stage: 'validating',
      code: 'READ_ERROR',
      reason: '文件读取失败',
      retryable: true
    };
  } finally {
    if (handle) {
      try { await handle.close(); } catch (err) { /* 忽略 */ }
    }
  }

  let sha256;
  try {
    sha256 = await hashFile(file.storedPath);
  } catch (err) {
    return {
      ok: false,
      stage: 'validating',
      code: 'READ_ERROR',
      reason: '文件读取失败',
      retryable: true
    };
  }
  if (context.seenHashes.has(sha256)) {
    return {
      ok: false,
      stage: 'validating',
      code: 'DUPLICATE',
      reason: '重复文件（与已上传文件内容相同），已跳过，计 1 篇',
      retryable: false,
      skipped: true
    };
  }
  context.seenHashes.add(sha256);
  context.totalBytes += file.size;
  file.sha256 = sha256;

  try {
    const buffer = await fsp.readFile(file.storedPath);
    const parsed = await parsePdfBuffer(buffer);
    file.pages = parsed.numpages || null;
    if (parsed.numpages > MAX_PAGES) {
      return {
        ok: false,
        stage: 'parsing',
        code: 'TOO_MANY_PAGES',
        reason: `超过单篇 ${MAX_PAGES} 页限制（${parsed.numpages} 页）`,
        retryable: true
      };
    }
    const textOnly = String(parsed.rawText || '')
      .replace(/\[\[GMPAGE:\d+\]\]/g, '')
      .replace(/\s+/g, '');
    if (textOnly.length < MIN_TEXT_CHARS || !/[\p{L}\p{N}]/u.test(textOnly)) {
      return {
        ok: false,
        stage: 'parsing',
        code: 'NO_TEXT',
        reason: '无文本层（扫描件或空白页）；MVP 不做 OCR',
        retryable: true
      };
    }
    return { ok: true, parsedDoc: { file, parsed } };
  } catch (err) {
    const message = String((err && err.message) || '');
    const name = String((err && err.name) || '');
    if (/password|encrypted/i.test(message) || /PasswordException/i.test(name)) {
      return {
        ok: false,
        stage: 'parsing',
        code: 'ENCRYPTED',
        reason: 'PDF 已加密，无法解析；请解密后重新上传',
        retryable: true
      };
    }
    return {
      ok: false,
      stage: 'parsing',
      code: 'CORRUPT',
      reason: 'PDF 损坏或格式不完整，无法解析',
      retryable: true
    };
  }
}

function formatPaperLabel(doc, filename) {
  const title = doc.metadata && doc.metadata.title && doc.metadata.title !== '未提取'
    ? doc.metadata.title
    : filename;
  const authors = doc.metadata && doc.metadata.authors && doc.metadata.authors !== '未提取'
    ? doc.metadata.authors
    : '';
  const year = doc.metadata && doc.metadata.year && doc.metadata.year !== '未提取'
    ? doc.metadata.year
    : '';
  const firstAuthor = authors ? authors.split(/,| and |;|、/)[0].trim() : '';
  const suffix = firstAuthor ? `（${firstAuthor}${year ? `, ${year}` : ''}）` : '';
  return `${title}${suffix}`;
}

function publicPaper(paper) {
  const fields = paper.extract.fields;
  return {
    id: paper.id,
    filename: paper.filename,
    metadata: {
      title: paper.extract.metadata.title,
      authors: paper.extract.metadata.authors,
      year: paper.extract.metadata.year,
      pages: paper.doc.metadata.pages,
      abstract: String(paper.extract.metadata.abstract || '').slice(0, 1500),
      referenceCount: (paper.extract.metadata.references || []).length,
      references: (paper.extract.metadata.references || []).slice(0, 20).map((item) => String(item).slice(0, 300))
    },
    fields: {
      research_question: fields.research_question.value,
      theory: fields.theory.value,
      method: fields.method.value,
      sample: fields.sample.value,
      findings: fields.findings.value,
      limitations: fields.limitations.value
    },
    fieldStatus: {
      research_question: fields.research_question.status,
      theory: fields.theory.status,
      method: fields.method.status,
      sample: fields.sample.status,
      findings: fields.findings.status,
      limitations: fields.limitations.status
    },
    status: paper.extract.extractedCount === 6 ? '已抽取' : '部分抽取'
  };
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value) => String(value).padStart(2, '0');
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

function buildReport(job, analysis, topics) {
  const gaps = analysis.gaps || [];
  const evidence = gaps.flatMap((gap) => gap.evidence || []);
  const successFiles = job.files.filter((file) => file.status === 'success');
  const failed = job.files.filter((file) => file.status === 'failed').length;
  const skipped = job.files.filter((file) => file.status === 'skipped').length;
  const pages = successFiles.reduce((sum, file) => sum + (file.pages || 0), 0);
  const durationMs = Math.max(0, (job.finishedAt || Date.now()) - (job.startedAt || job.createdAt));
  const strengthCounts = { A: 0, B: 0, C: 0 };
  for (const gap of gaps) strengthCounts[gap.strength] = (strengthCounts[gap.strength] || 0) + 1;
  const evidenceSufficient = gaps.length >= 5;
  const evidenceNotice = evidenceSufficient
    ? `已找到 ${gaps.length} 条已验证缺口（达到 ≥5 条门槛）。`
    : gaps.length === 0
      ? '证据不足：未找到可验证的研究缺口。系统没有硬凑结果；建议补充不同方法、人群或结论的文献，或调整研究方向后重试。'
      : `证据不足：仅找到 ${gaps.length} 条已验证缺口（少于 5 条）。系统未硬凑结果；建议补充不同方法、人群或结论的文献。`;
  const topicNotice = topics.length === 0
    ? (gaps.length < 2
      ? '证据不足：不同缺口少于 2 条，未生成选题。'
      : '未生成选题。')
    : null;

  const errorMessage = job.error
    || (successFiles.length === 0 && job.status !== 'cancelled'
      ? '全部文件未能解析，未生成报告。请检查文件格式后重试或重新上传。'
      : null);

  return {
    aiLabel: 'AI 生成，需核验',
    demo: job.mode === 'demo',
    demoMode: job.demoMode,
    direction: job.direction || '',
    generatedAt: Date.now(),
    expiresAt: job.expiresAt,
    overview: {
      status: job.status,
      files: job.files.length,
      success: successFiles.length,
      failed,
      skipped,
      pages,
      durationMs,
      durationText: formatDuration(durationMs),
      gapCount: gaps.length,
      topicCount: topics.length,
      evidenceCount: evidence.length,
      strengthCounts,
      evidenceSufficient,
      evidenceNotice,
      topicNotice,
      directionNote: (analysis.stats && analysis.stats.directionNote) || null,
      errorMessage
    },
    gaps,
    topics,
    evidence,
    failures: job.failures.slice(),
    papers: job.papers.map(publicPaper),
    analysis: {
      engine: 'rules-v1',
      ...analysis.stats
    },
    citationNotice: '所有 quote 均来自上传 PDF 的解析文本，并通过空白 / 标点归一化后的子串校验；未通过校验的候选已丢弃。'
  };
}

function emptyAnalysis() {
  return {
    gaps: [],
    stats: {
      candidateCount: 0,
      verifiedCandidateCount: 0,
      unverifiedDropped: 0,
      unclassifiedDropped: 0,
      singleSourceDropped: 0,
      clusterCount: 0,
      gapCount: 0,
      evidenceCount: 0,
      directionMatched: 0,
      directionNote: null
    }
  };
}

function finalizeFailed(job, message, stage) {
  if (job.deleted) return;
  job.status = 'failed';
  job.failedStage = stage || job.stage;
  job.error = message;
  job.finishedAt = Date.now();
  job.updatedAt = Date.now();
  job.cancelled = false;
  job.result = job.result || buildReport(job, job.internal.analysis || emptyAnalysis(), job.internal.topics || []);
}

function finalizeCancelled(job) {
  if (job.deleted) return;
  if (job.status === 'failed' || job.status === 'completed' || job.status === 'partial') return;
  job.status = 'cancelled';
  job.cancelled = true;
  job.error = null;
  job.finishedAt = Date.now();
  job.updatedAt = Date.now();
  job.result = job.result || buildReport(job, job.internal.analysis || emptyAnalysis(), job.internal.topics || []);
}

function determineTerminalStatus(job) {
  const success = job.files.filter((file) => file.status === 'success').length;
  const failed = job.files.filter((file) => file.status === 'failed').length;
  if (success === 0) return 'failed';
  if (failed > 0) return 'partial';
  return 'completed';
}

async function runJob(job) {
  if (job.deleted) return;
  if (job.cancelled || job.cancelRequested) {
    finalizeCancelled(job);
    return;
  }
  job.status = 'processing';
  job.stage = job.mode === 'demo' ? 'generating_corpus' : 'validating';
  job.progress = 0;
  job.startedAt = Date.now();
  job.finishedAt = null;
  job.updatedAt = Date.now();
  job.cancelRequested = false;
  job.cancelled = false;
  job.error = null;
  job.failedStage = null;
  job.result = null;
  job.failures = [];
  job.papers = [];
  job.internal.parsed = [];
  job.internal.analysis = null;
  job.internal.topics = [];
  job.runCount = (job.runCount || 0) + 1;

  try {
    if (job.mode === 'demo') {
      setStage(job, 'generating_corpus', 2);
      const generated = await generateDemoCorpus(job.demoMode, job.internal.dir);
      job.files = generated.map((file, index) => ({
        id: `F${index + 1}`,
        name: file.filename,
        size: file.size,
        storedPath: file.path,
        mimetype: file.mimetype || 'application/pdf',
        status: 'pending',
        failureCode: null,
        failureReason: null,
        failureStage: null,
        pages: null,
        retryable: true
      }));
      if (!job.direction) job.direction = DEMO_DIRECTION;
      setStage(job, 'generating_corpus', 4);
      await tick();
    }

    checkCancel(job);
    setStage(job, 'validating', 5);
    job.files.forEach((file, index) => {
      if (index >= MAX_FILES && file.status !== 'skipped') {
        failFile(job, file, 'validating', 'TOO_MANY_FILES', '超过单次 100 个文件限制，未处理', false);
      }
    });

    setStage(job, 'parsing', 8);
    const context = { totalBytes: 0, seenHashes: new Set(), parsedCount: 0 };
    const parsedDocs = [];
    const totalFiles = Math.max(1, job.files.length);

    for (let index = 0; index < job.files.length; index += 1) {
      checkCancel(job);
      const file = job.files[index];
      if (file.status === 'failed' || file.status === 'skipped') {
        job.progress = 8 + Math.round(((index + 1) / totalFiles) * 47);
        job.updatedAt = Date.now();
        continue;
      }

      file.status = 'parsing';
      file.failureCode = null;
      file.failureReason = null;
      file.failureStage = null;
      job.updatedAt = Date.now();

      const result = await validateAndParseFile(job, file, index, context);
      if (result.ok) {
        file.status = 'success';
        parsedDocs.push(result.parsedDoc);
        context.parsedCount += 1;
      } else {
        failFile(job, file, result.stage, result.code, result.reason, result.retryable, result.skipped);
      }

      job.progress = 8 + Math.round(((index + 1) / totalFiles) * 47);
      job.updatedAt = Date.now();
      await tick();
    }

    checkCancel(job);
    if (!parsedDocs.length) {
      finalizeFailed(job, '全部文件解析失败，未生成研究缺口。请检查文件格式后重试或重新上传。', 'parsing');
      return;
    }

    setStage(job, 'extracting', 55);
    for (let index = 0; index < parsedDocs.length; index += 1) {
      checkCancel(job);
      const parsedDoc = parsedDocs[index];
      try {
        const doc = buildDocumentModel(parsedDoc.parsed);
        const extract = extractPaper(doc, parsedDoc.file.name);
        const paper = {
          id: `P${job.papers.length + 1}`,
          fileId: parsedDoc.file.id,
          filename: parsedDoc.file.name,
          doc,
          extract,
          label: formatPaperLabel(doc, parsedDoc.file.name)
        };
        job.papers.push(paper);
      } catch (err) {
        failFile(job, parsedDoc.file, 'extracting', 'EXTRACT_ERROR', '文本抽取失败，已跳过该文献', true);
      }
      job.progress = 55 + Math.round(((index + 1) / parsedDocs.length) * 17);
      job.updatedAt = Date.now();
      await tick();
    }

    checkCancel(job);
    if (!job.papers.length) {
      finalizeFailed(job, '全部文献抽取失败，未生成研究缺口。可重试失败文件。', 'extracting');
      return;
    }

    setStage(job, 'analyzing', 72);
    const analysis = analyzeGaps(job.papers, {
      direction: job.direction,
      onStage: (stage, progress) => {
        if (!job.cancelRequested) setStage(job, stage, progress);
      }
    });
    job.internal.analysis = analysis;
    checkCancel(job);

    setStage(job, 'generating', 90);
    const topics = generateTopics(analysis.gaps, { direction: job.direction });
    job.internal.topics = topics;

    job.status = determineTerminalStatus(job);
    const report = buildReport(job, analysis, topics);
    job.result = report;
    job.stage = 'completed';
    job.progress = 100;
    job.finishedAt = Date.now();
    job.updatedAt = Date.now();
    if (job.status === 'failed') {
      job.error = '全部文件未能解析，未生成研究缺口。';
    }
  } catch (err) {
    if (err instanceof CancelError || job.cancelRequested) {
      finalizeCancelled(job);
      return;
    }
    console.error(`[job ${job.id}] 处理失败: ${err && err.code ? err.code : 'INTERNAL_ERROR'}`);
    finalizeFailed(job, '分析过程中发生错误，未生成报告。可重试失败文件。', job.stage);
  }
}

function handleUnexpectedJobError(job, err) {
  if (!job || isTerminal(job.status)) return;
  if (job.cancelRequested) {
    finalizeCancelled(job);
    return;
  }
  console.error(`[job ${job.id}] 未捕获错误: ${err && err.code ? err.code : 'INTERNAL_ERROR'}`);
  finalizeFailed(job, '分析过程中发生错误，未生成报告。可重试失败文件。', job.stage);
}

/* ------------------------------ API ------------------------------ */

app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'gap-miner-mvp',
    version: '0.1.0',
    time: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
    activeJobs: getJobCount()
  });
});

app.post('/api/analyze', rateLimit, uploadMiddleware, async (req, res) => {
  const files = Array.isArray(req.files) ? req.files : [];
  if (!files.length) {
    cleanupStaging(req);
    return res.status(400).json({ error: '请选择至少一个 PDF 文件', code: 'NO_FILES' });
  }

  const direction = String((req.body && req.body.direction) || req.query.direction || '').slice(0, 200).trim();
  const job = createJob({ mode: 'upload', direction, files: [] });

  try {
    const entries = [];
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      const originalName = sanitizeFilename(decodeOriginalName(file.originalname || `file_${index + 1}.pdf`));
      const targetName = `${String(index + 1).padStart(3, '0')}_${crypto.randomBytes(8).toString('hex')}.pdf`;
      const targetPath = path.join(job.internal.dir, targetName);
      await moveFile(file.path, targetPath);
      entries.push({
        id: `F${index + 1}`,
        name: originalName,
        size: file.size,
        storedPath: targetPath,
        mimetype: file.mimetype || '',
        status: 'pending',
        failureCode: null,
        failureReason: null,
        failureStage: null,
        pages: null,
        retryable: true
      });
    }
    job.files = entries;
    cleanupStaging(req);
    res.status(200).json({ jobId: job.id, status: job.status, mode: 'upload' });
    setImmediate(() => {
      runJob(job).catch((err) => handleUnexpectedJobError(job, err));
    });
  } catch (err) {
    cleanupStaging(req);
    try {
      fs.rmSync(job.internal.dir, { recursive: true, force: true, maxRetries: 2 });
    } catch (cleanupError) {
      // 忽略临时目录清理失败。
    }
    deleteJob(job.id);
    res.status(500).json({ error: '文件保存失败，请重试', code: 'SAVE_ERROR' });
  }
});

app.post('/api/demo', rateLimit, (req, res) => {
  const mode = String((req.body && req.body.mode) || req.query.mode || 'normal').toLowerCase();
  if (!['normal', 'sparse', 'allfail'].includes(mode)) {
    return res.status(400).json({ error: 'mode 必须是 normal、sparse 或 allfail', code: 'BAD_MODE' });
  }
  const direction = String((req.body && req.body.direction) || '').slice(0, 200).trim() || DEMO_DIRECTION;
  const job = createJob({ mode: 'demo', demoMode: mode, direction, files: [] });
  res.status(200).json({ jobId: job.id, status: job.status, mode: 'demo', demoMode: mode });
  setImmediate(() => {
    runJob(job).catch((err) => handleUnexpectedJobError(job, err));
  });
});

app.get('/api/jobs/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: '任务不存在或已过期（TTL 24 小时）', code: 'JOB_NOT_FOUND' });
  }
  res.json(serializeJob(job));
});

app.get('/api/jobs/:id/result', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: '任务不存在或已过期（TTL 24 小时）', code: 'JOB_NOT_FOUND' });
  }
  if (!isTerminal(job.status) || !job.result) {
    return res.status(409).json({
      error: '分析尚未完成',
      code: 'NOT_READY',
      status: job.status,
      stage: job.stage,
      progress: Math.round(job.progress || 0)
    });
  }
  res.json({ jobId: job.id, status: job.status, ...job.result });
});

app.post('/api/jobs/:id/cancel', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: '任务不存在或已过期（TTL 24 小时）', code: 'JOB_NOT_FOUND' });
  }
  if (isTerminal(job.status)) {
    return res.json({ jobId: job.id, status: job.status, message: '任务已结束' });
  }
  job.cancelRequested = true;
  job.updatedAt = Date.now();
  if (!job.startedAt) finalizeCancelled(job);
  res.json({
    jobId: job.id,
    status: job.status === 'cancelled' ? 'cancelled' : 'cancelling',
    message: job.status === 'cancelled' ? '已取消' : '取消请求已提交'
  });
});

app.post('/api/jobs/:id/retry', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: '任务不存在或已过期（TTL 24 小时）', code: 'JOB_NOT_FOUND' });
  }
  if (!isTerminal(job.status)) {
    return res.status(409).json({ error: '任务仍在进行中，不能重试', code: 'BUSY', status: job.status });
  }
  const requestedIds = req.body && Array.isArray(req.body.fileIds)
    ? req.body.fileIds.map(String)
    : [];
  let targets = job.files.filter((file) => file.status === 'failed' && file.retryable);
  if (requestedIds.length) {
    targets = targets.filter((file) => requestedIds.includes(file.id));
  }
  if (!targets.length) {
    return res.status(400).json({ error: '没有可重试的失败文件', code: 'NO_RETRYABLE' });
  }

  job.status = 'queued';
  job.stage = 'queued';
  job.progress = 0;
  job.startedAt = null;
  job.finishedAt = null;
  job.error = null;
  job.result = null;
  job.failures = [];
  job.papers = [];
  job.cancelled = false;
  job.cancelRequested = false;
  job.failedStage = null;
  job.internal.parsed = [];
  job.internal.analysis = null;
  job.internal.topics = [];
  for (const file of job.files) {
    file.status = 'pending';
    file.failureCode = null;
    file.failureReason = null;
    file.failureStage = null;
    file.retryable = true;
  }

  res.json({ jobId: job.id, status: 'queued', retried: targets.length });
  setImmediate(() => {
    runJob(job).catch((err) => handleUnexpectedJobError(job, err));
  });
});

app.delete('/api/jobs/:id', (req, res) => {
  const job = getJob(req.params.id);
  if (!job) {
    return res.status(404).json({ error: '任务不存在或已过期', code: 'JOB_NOT_FOUND' });
  }
  if (!isTerminal(job.status)) {
    job.cancelRequested = true;
  }
  job.deleted = true;
  deleteJob(job.id);
  res.json({ jobId: req.params.id, deleted: true });
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: '接口不存在', code: 'API_NOT_FOUND' });
});

app.use(express.static(path.join(__dirname, 'public')));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'JSON 格式错误', code: 'BAD_JSON' });
  }
  console.error(`[server] 未处理错误: ${err && err.code ? err.code : 'INTERNAL_ERROR'}`);
  res.status(500).json({ error: '服务内部错误', code: 'INTERNAL_ERROR' });
});

if (require.main === module) {
  const server = app.listen(PORT, () => {
    console.log(`缺口挖掘助手 MVP 已启动: http://localhost:${PORT}`);
    console.log(`健康检查: http://localhost:${PORT}/api/health`);
  });
  server.on('error', (err) => {
    console.error(`[server] 启动失败: ${err && err.code ? err.code : 'UNKNOWN'}`);
    process.exitCode = 1;
  });
}

module.exports = app;
