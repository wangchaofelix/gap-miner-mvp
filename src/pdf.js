'use strict';

/**
 * PDF 文本解析、分页标记、分节 / 分段与 quote 归一化校验。
 * 只处理文本型 PDF；不做 OCR。
 */

const PAGE_MARKER_SOURCE = '\\[\\[GMPAGE:(\\d+)\\]\\]';

let pdfjsPromise = null;
function getPdfjs() {
  if (!pdfjsPromise) {
    // pdfjs-dist 4.x 是 ESM；在 CommonJS 中按需动态加载。
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs');
  }
  return pdfjsPromise;
}

function pageItemsToText(items) {
  let lastY;
  let text = '';
  for (const item of items) {
    if (!item || typeof item.str !== 'string') continue;
    const y = item.transform ? item.transform[5] : undefined;
    if (typeof lastY === 'undefined' || lastY === y || typeof y === 'undefined') {
      text += item.str;
    } else {
      text += '\n' + item.str;
    }
    lastY = y;
  }
  return text;
}

async function parsePdfBuffer(buffer) {
  const pdfjs = await getPdfjs();
  const data = new Uint8Array(buffer);
  const loadingTask = pdfjs.getDocument({
    data,
    useSystemFonts: true,
    isEvalSupported: false,
    disableFontFace: true
  });

  let doc;
  try {
    doc = await loadingTask.promise;
    const pages = [];
    let rawText = '';
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      const textContent = await page.getTextContent({
        normalizeWhitespace: false,
        disableCombineTextItems: false
      });
      const text = pageItemsToText(textContent.items);
      pages.push({ pageNumber, text });
      rawText += `[[GMPAGE:${pageNumber}]]\n${text}\n`;
      page.cleanup();
    }

    let info = {};
    try {
      const metadata = await doc.getMetadata();
      info = (metadata && metadata.info) || {};
    } catch (err) {
      info = {};
    }

    const numpages = doc.numPages;
    await doc.destroy();
    return { numpages, info, pages, rawText };
  } catch (err) {
    try {
      if (doc) await doc.destroy();
    } catch (destroyError) {
      // 忽略销毁失败，保留原始解析错误。
    }
    throw err;
  }
}

function splitPages(rawText) {
  const re = new RegExp(PAGE_MARKER_SOURCE, 'g');
  const matches = [];
  let match;
  while ((match = re.exec(rawText)) !== null) {
    matches.push({ index: match.index, end: match.index + match[0].length, page: Number(match[1]) });
  }
  if (!matches.length) {
    return [{ pageNumber: null, text: rawText }];
  }
  return matches.map((item, index) => {
    const start = item.end;
    const end = index + 1 < matches.length ? matches[index + 1].index : rawText.length;
    return { pageNumber: item.page, text: rawText.slice(start, end) };
  });
}

const KNOWN_HEADING = /^(?:(?:\d+(?:\.\d+)*\.?)\s*)?(abstract|摘要|introduction|引言|background|研究背景|literature review|文献综述|theoretical framework|理论框架|conceptual framework|related work|method|methods|methodology|研究方法|data and methods?|research design|研究设计|findings?|results?|研究结果|结果|analysis|discussion|讨论|conclusions?|结论|limitations?(?:\s+and\s+future\s+research)?|研究局限|局限(?:\s*与\s*未来研究)?|future (?:research|studies)|未来研究|implications?|启示|references?|参考文献|bibliography|appendix|附录)\s*[:：]?$/i;

const CHINESE_HEADING = /^(?:第[一二三四五六七八九十0-9]+[章节部分]\s*)?[一-鿿]{2,20}$/;

function isPageNumberLine(text) {
  return /^\s*(?:page\s*)?[-–—]?\s*\d{1,4}\s*[-–—]?\s*$/i.test(text);
}

const COMPACT_HEADINGS = new Set([
  'abstract', 'introduction', 'background', 'literaturereview', 'relatedwork',
  'theoreticalframework', 'conceptualframework', 'methods', 'methodology',
  'researchdesign', 'dataandmethods', 'findings', 'results', 'analysis',
  'discussion', 'conclusion', 'limitations', 'limitationsandfutureresearch',
  'futureresearch', 'implications', 'references', 'bibliography', 'appendix'
]);

function isHeading(text) {
  const value = String(text || '').trim();
  if (!value || value.length > 110) return false;
  if (isPageNumberLine(value)) return false;
  if (/[,;，；]$/.test(value)) return false;
  if (/^[•\-–—*]/.test(value)) return false;
  if (KNOWN_HEADING.test(value)) return true;
  const compact = value.toLowerCase().replace(/^\d+(?:\.\d+)*\.?\s*/, '').replace(/[^a-z]/g, '');
  if (compact && COMPACT_HEADINGS.has(compact)) return true;
  if (/^(?:\d+(?:\.\d+)*\.?\s+)[A-Z][A-Za-z0-9\-–—,'"()&: ]{2,90}$/.test(value) && !/[.!?]$/.test(value)) {
    return true;
  }
  if (CHINESE_HEADING.test(value) && /摘要|引言|方法|结果|讨论|结论|局限|未来|综述|理论|发现|参考文献/.test(value)) {
    return true;
  }
  const words = value.split(/\s+/);
  if (/^[A-Z][A-Z0-9 \-–—&,'()]{3,60}$/.test(value) && words.length <= 8) {
    return true;
  }
  return false;
}

function sectionKind(heading) {
  const value = String(heading || '')
    .toLowerCase()
    .replace(/^\d+(?:\.\d+)*\.?\s*/, '');
  if (/abstract|摘要/.test(value)) return 'abstract';
  if (/introduction|引言|background|研究背景/.test(value)) return 'intro';
  if (/literature|review|文献综述|related work/.test(value)) return 'lit';
  if (/theor|framework|理论/.test(value)) return 'theory';
  if (/method|methodology|research design|data and method|研究方法|研究设计/.test(value)) return 'method';
  if (/finding|results?|结果|发现/.test(value)) return 'results';
  if (/discussion|讨论/.test(value)) return 'discussion';
  if (/conclusion|结论/.test(value)) return 'conclusion';
  if (/limitation|future|局限|未来/.test(value)) return 'limitations';
  if (/reference|bibliography|参考文献/.test(value)) return 'references';
  if (/appendix|附录/.test(value)) return 'appendix';
  return 'other';
}

function cleanTitle(text) {
  let value = String(text || '').replace(/\s+/g, ' ').trim();
  value = value.replace(/^[-–—•\s]+/, '').trim();
  if (value.length > 300) value = value.slice(0, 300).trim();
  return value;
}

function looksLikeAuthors(text) {
  const value = String(text || '').trim();
  if (!value || value.length > 180) return false;
  if (/^(abstract|keywords?|doi|received|accepted|copyright|vol\.?|issue|page)\b/i.test(value)) return false;
  if (/[.!?]$/.test(value)) return false;
  if (!/[A-Za-z一-鿿]/.test(value)) return false;
  const core = value.replace(/\s*\|\s*(19|20)\d{2}\s*$/, '').trim();
  return /,| and |、|;/.test(core)
    || /^[A-Z][A-Za-z.\-]+(?:\s+[A-Z][A-Za-z.\-]+){1,4}$/.test(core);
}

/**
 * 把解析后的纯文本转换为分页 / 分节 / 分段模型。
 */
function buildDocumentModel(parsed) {
  const pages = (parsed.pages || []).map((page) => ({
    pageNumber: page.pageNumber == null ? null : Number(page.pageNumber),
    text: String(page.text || '').replace(/\u0000/g, '')
  }));

  const pageRanges = [];
  let offset = 0;
  for (const page of pages) {
    pageRanges.push({ pageNumber: page.pageNumber, start: offset, end: offset + page.text.length });
    offset += page.text.length + 1;
  }

  const fullText = pages.map((page) => page.text).join('\n');
  const rawLines = fullText.split('\n');
  const lines = [];
  let cursor = 0;
  for (const text of rawLines) {
    lines.push({ text, start: cursor, end: cursor + text.length });
    cursor += text.length + 1;
  }

  const pageForOffset = (position) => {
    for (const range of pageRanges) {
      if (position >= range.start && position <= range.end) return range.pageNumber;
    }
    return null;
  };

  const nonEmpty = lines.filter((line) => line.text.trim());
  const info = parsed.info || {};
  const infoTitle = info.Title || info.title || '';
  const title = cleanTitle(infoTitle) || cleanTitle(nonEmpty[0] ? nonEmpty[0].text : '');
  let authors = info.Author || info.author || '';
  let year = '';
  for (const line of nonEmpty.slice(0, 14)) {
    const yearMatch = line.text.match(/\b(19|20)\d{2}\b/);
    if (!year && yearMatch) year = yearMatch[0];
    if (!authors && line !== nonEmpty[0] && looksLikeAuthors(line.text)) {
      authors = line.text
        .replace(/\s*\|\s*(19|20)\d{2}\s*$/, '')
        .replace(/\s+\b(19|20)\d{2}\b\s*$/, '')
        .replace(/\s+/g, ' ')
        .trim();
    }
  }
  authors = String(authors || '').replace(/\s+/g, ' ').trim();

  const headingIndexes = new Set();
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const value = line.text.trim();
    if (!value) continue;
    if (line === nonEmpty[0]) continue;
    if (line === nonEmpty[1]) {
      const compactSecond = value.toLowerCase().replace(/^\d+(?:\.\d+)*\.?\s*/, '').replace(/[^a-z]/g, '');
      if (!KNOWN_HEADING.test(value) && !COMPACT_HEADINGS.has(compactSecond)) continue;
    }
    if (isHeading(value)) headingIndexes.add(index);
  }

  const sections = [];
  let current = { heading: '正文', kind: 'other', lines: [], headingLine: null };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (headingIndexes.has(index)) {
      if (current.lines.some((item) => item.text.trim())) sections.push(current);
      current = {
        heading: line.text.replace(/\s+/g, ' ').trim(),
        kind: sectionKind(line.text),
        lines: [],
        headingLine: line
      };
    } else {
      current.lines.push(line);
    }
  }
  if (current.lines.some((item) => item.text.trim())) sections.push(current);

  const firstHeadingStart = sections.find((section) => section.headingLine)
    ? sections.find((section) => section.headingLine).headingLine.start
    : null;

  const paragraphs = [];
  for (const section of sections) {
    if (section.kind === 'references' || section.kind === 'appendix') continue;
    if (!section.headingLine && firstHeadingStart !== null) continue;

    const groups = [];
    let group = [];
    for (const line of section.lines) {
      const value = line.text.trim();
      if (!value) {
        if (group.length) {
          groups.push(group);
          group = [];
        }
        continue;
      }
      if (isPageNumberLine(value)) continue;
      group.push(line);
    }
    if (group.length) groups.push(group);

    for (const linesInGroup of groups) {
      const text = linesInGroup
        .map((line) => line.text.trim())
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (text.length < 20) continue;
      paragraphs.push({
        section: section.heading,
        sectionKind: section.kind,
        paragraph: 0,
        text,
        start: linesInGroup[0].start,
        end: linesInGroup[linesInGroup.length - 1].end,
        page: pageForOffset(linesInGroup[0].start)
      });
    }
  }

  const counters = new Map();
  for (const paragraph of paragraphs) {
    const next = (counters.get(paragraph.section) || 0) + 1;
    counters.set(paragraph.section, next);
    paragraph.paragraph = next;
  }

  const abstractSection = sections.find((section) => section.kind === 'abstract');
  const abstract = abstractSection
    ? paragraphs.filter((p) => p.section === abstractSection.heading).map((p) => p.text).join(' ')
    : '';

  const references = [];
  for (const section of sections) {
    if (section.kind !== 'references') continue;
    for (const line of section.lines) {
      const value = line.text.replace(/\s+/g, ' ').trim();
      if (value.length >= 10 && !isPageNumberLine(value)) references.push(value);
      if (references.length >= 50) break;
    }
    if (references.length >= 50) break;
  }

  return {
    fullText,
    pages,
    pageRanges,
    lineCount: lines.length,
    sections,
    paragraphs,
    pageForOffset,
    metadata: {
      title: title || '未提取',
      authors: authors || '未提取',
      year: year || '未提取',
      pages: pages.length,
      abstract,
      references
    }
  };
}

function normalizeDisplay(text) {
  return String(text || '')
    .normalize('NFKC')
    .replace(/ /g, ' ')
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[‐-―−]/g, '-')
    .replace(/…/g, '...')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 校验用归一化：空白 + 标点归一化后比较子串。
 * 保留字母、数字与中文；标点统一视为分隔符。
 */
function normalizeForMatch(text) {
  return normalizeDisplay(text)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function verifyQuote(quote, fullText) {
  const needle = normalizeForMatch(quote);
  if (!needle || needle.length < 8) return false;
  const haystack = normalizeForMatch(fullText);
  if (!haystack) return false;
  return haystack.includes(needle);
}

function splitSentences(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  return clean
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(\[])|(?<=[。！？；])/u)
    .map((sentence) => sentence.replace(/\s+/g, ' ').trim())
    .filter((sentence) => sentence.length >= 12);
}

function truncate(text, maxLength) {
  const value = String(text || '');
  if (value.length <= maxLength) return value;
  return `${value.slice(0, Math.max(0, maxLength - 1)).trim()}…`;
}

module.exports = {
  parsePdfBuffer,
  buildDocumentModel,
  normalizeDisplay,
  normalizeForMatch,
  verifyQuote,
  splitSentences,
  truncate,
  isHeading,
  sectionKind
};
