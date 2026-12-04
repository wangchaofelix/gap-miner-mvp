'use strict';

/**
 * 研究缺口：候选生成、关键词 / Jaccard 聚类、证据验证、强度判定与排序。
 *
 * 红线：
 * - 候选 quote 必须来自解析文本，并在空白 / 标点归一化后是全文子串。
 * - 未通过校验的候选直接丢弃，不进入报告。
 * - A/B 级跨文献缺口至少 2 篇支持；C 级只允许单篇明确局限并标注。
 */

const { normalizeForMatch, verifyQuote, truncate } = require('./pdf');

const TYPE = {
  METHOD: '方法缺口',
  THEORY: '理论缺口',
  CONTEXT: '情境/人群缺口',
  CONFLICT: '结论冲突'
};

const STOPWORDS = new Set((
  'the and of to in for on with as is are was were be been being that this these those it its their they we our '
  + 'study studies research paper article findings results however although while from by at or an a not than into '
  + 'about between across within can could should would may might also more most some such other others using used use '
  + 'based has have had does do did how why what which who whom whose when where there here then thus therefore '
  + 'also very much many both each few further future'
).split(/\s+/).filter(Boolean));

// 不再使用平台劳动专用的 THEME_META / THEME_TYPE。
// 缺口标题与摘要从聚类中的代表 quote 与关键词生成，避免把其他领域文献套上预设主题。

function tokenize(text) {
  const lower = String(text || '').toLowerCase();
  const words = lower.match(/[a-z][a-z'-]{2,}/g) || [];
  const tokens = [];
  for (const word of words) {
    const value = word.replace(/^['-]+|['-]+$/g, '');
    if (value.length < 3 || STOPWORDS.has(value)) continue;
    tokens.push(value);
    if (value.endsWith('ies') && value.length > 5) tokens.push(`${value.slice(0, -3)}y`);
    else if (value.endsWith('ing') && value.length > 6) tokens.push(value.slice(0, -3));
    else if (value.endsWith('ed') && value.length > 5) tokens.push(value.slice(0, -2));
    else if (value.endsWith('s') && value.length > 4) tokens.push(value.slice(0, -1));
  }
  const cjkRuns = lower.match(/[一-鿿]{2,}/g) || [];
  for (const run of cjkRuns) {
    for (let index = 0; index < run.length - 1; index += 1) {
      tokens.push(run.slice(index, index + 2));
    }
  }
  return [...new Set(tokens)];
}

function jaccard(tokensA, tokensB) {
  if (!tokensA || !tokensB || !tokensA.size || !tokensB.size) return 0;
  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) intersection += 1;
  }
  return intersection / (tokensA.size + tokensB.size - intersection);
}

const CONFLICT_PATTERN = /(结论|结果|研究|文献|证据|发现)[^。；;]{0,24}(相反|矛盾|冲突|分歧|不一致)|(相反|矛盾|冲突|分歧|不一致)[^。；;]{0,24}(结论|结果|研究|文献|证据|发现)/i;

function classifyCandidate(text) {
  const value = String(text || '').toLowerCase();
  const has = (...words) => words.some((word) => value.includes(word));

  if (CONFLICT_PATTERN.test(value)) return { type: TYPE.CONFLICT };
  if (has('concept', 'conceptual', 'definition', 'define', 'operational', 'operationalize',
    'measure', 'measurement', 'construct', 'conflate', 'conflated',
    '概念', '定义', '操作化', '测量', '测度', '指标')) {
    return { type: TYPE.THEORY };
  }
  if (has('theoretical', 'theory', 'framework', 'mechanism', 'perspective', 'lens', 'paradigm',
    '理论', '框架', '机制', '解释', '视角', '范式', '命题', '假设')) {
    return { type: TYPE.THEORY };
  }
  if (has('method', 'methodology', 'data', 'survey', 'sample', 'sampling', 'causal',
    'identification', 'regression', 'interview', 'questionnaire', 'experiment',
    '方法', '数据', '样本', '抽样', '因果', '识别', '回归', '问卷', '访谈', '实验', '变量', '模型')) {
    return { type: TYPE.METHOD };
  }
  if (has('population', 'group', 'industry', 'region', 'country', 'context', 'gender', 'age',
    'education', 'skill', 'firm', 'organization', 'heterogeneity',
    '群体', '人群', '行业', '地区', '国家', '情境', '背景', '性别', '年龄', '学历', '技能',
    '企业', '组织', '异质性')) {
    return { type: TYPE.CONTEXT };
  }
  // 兜底：不丢弃已通过 quote 校验的局限句，归入方法/证据缺口。
  return { type: TYPE.METHOD };
}

function paragraphContext(paper, sentence) {
  const paragraph = (paper.doc.paragraphs || []).find((item) => (
    item.section === sentence.section && item.paragraph === sentence.paragraph
  ));
  if (!paragraph) return '';
  return truncate(paragraph.text, 800);
}

function buildEvidence(candidate, paper, strength) {
  const section = candidate.section || '未分节';
  const paragraph = candidate.paragraph || 1;
  const pageLabel = candidate.page ? `第${candidate.page}页` : '页码未定位';
  return {
    paperId: candidate.paperId,
    paperLabel: candidate.paperLabel || (paper && paper.label) || candidate.paperId,
    filename: candidate.filename || (paper && paper.filename) || '',
    quote: candidate.quote,
    page: candidate.page == null ? null : candidate.page,
    pageLabel,
    section,
    paragraph,
    locator: `${pageLabel} · ${section} · 第${paragraph}段`,
    context: candidate.context || '',
    sourceType: candidate.sourceType || 'limitation',
    strength,
    verified: true,
    matchType: 'normalized',
    aiLabel: 'AI 生成，需核验'
  };
}

function isNoisyQuote(text) {
  const value = String(text || '').trim();
  if (value.length < 20 || value.length > 700) return true;
  if (/^[A-Z][A-Za-z-]+,\s*[A-Z]\./.test(value)) return true;
  if (/^To address these limitations/i.test(value)) return true;
  if (/^(references?|bibliography|参考文献)\b/i.test(value)) return true;
  const cleaned = value.replace(/^[·•\s]*\d{1,4}[·•\s]*/, '');
  if (/^[一二三四五六七八九十]+、[^。；;]{0,40}/.test(cleaned)) {
    const body = cleaned.replace(/^[一二三四五六七八九十]+、[^。；;]{0,40}/, '');
    if (!/(局限|不足|尚未|缺乏|无法|难以|风险|问题|挑战|未来|需要|差距)/.test(body)) return true;
  }
  const digits = (value.match(/\d/g) || []).length;
  if (digits / value.length > 0.18) return true;
  if (digits > 6 && /表\s*\d+|图\s*\d+|（\s*\d+\s*）|\(\s*\d+\s*\)|\*\*\*|标准误|回归系数|观测值|变量/.test(value)) return true;
  return false;
}

function titleFromQuote(quote) {
  let value = String(quote || '').replace(/\s+/g, ' ').trim();
  value = value.replace(/^[·•\s]*\d{1,4}[·•\s]*/, '');
  value = value.replace(/^[一-鿿]{2,4}、[一-鿿]{2,4}：\s*/, '');
  value = value.replace(/^.*?[（(][一二三四五六七八九十]+[）)]\s*[^，。；;]{0,24}\s*/, '');
  value = value.replace(/^[（(](?:[一二三四五六七八九十]+|\d+)[）)]\s*[^，。；;]{0,24}\s*/, '');
  value = value.replace(/^(现有研究|已有研究|当前研究|相关研究|既有研究|本文|本研究|该研究|文献|研究表明|研究发现)[，,:：\s]*/, '');
  value = value.replace(/^(总体而言|首先|其次|再次|然而|但是|因此|此外|同时|另外|最后)[，,：:\s]*/, '');
  value = value.replace(/^(表明|说明|发现|研究显示|结果显示|这意味着|这说明)[，,：:\s]*/, '');
  value = value.replace(/([一-鿿])\s+(?=[一-鿿])/g, '$1');

  const clauses = value
    .split(/[。；;!?！？]/)
    .flatMap((sentence) => sentence.split(/[，,]/))
    .map((clause) => clause
      .replace(/^[，,、\s]+/, '')
      .replace(/^(表明|说明|发现|研究显示|结果显示|这意味着|这说明|总体而言|首先|其次|再次|然而|但是|因此|此外|同时|另外|最后)[，,：:\s]*/, '')
      .trim())
    .filter((clause) => clause.length >= 8);
  if (!clauses.length) return '';
  const scored = clauses.map((clause) => ({
    clause,
    score: (/(局限|不足|尚未|缺乏|无法|难以|风险|偏低|不平等|问题|挑战|需要|未来|差距|异质|limit|future|gap|however)/i.test(clause) ? 2 : 0)
      + Math.min(clause.length, 60) / 60
  })).sort((a, b) => b.score - a.score);
  const title = scored[0].clause;
  if (/^(to address these limitations|future research should|this (?:study|paper|article)|these findings|the (?:study|paper))\b/i.test(title)) return '';
  return truncate(title, 56);
}

function titleForCluster(cluster) {
  const titles = cluster.candidates
    .map((candidate) => titleFromQuote(candidate.quote))
    .filter(Boolean)
    .sort((a, b) => {
      const aScore = a.length + (/(局限|不足|尚未|缺乏|无法|难以|风险|偏低|不平等|问题|挑战|需要|未来|差距|异质)/.test(a) ? 20 : 0);
      const bScore = b.length + (/(局限|不足|尚未|缺乏|无法|难以|风险|偏低|不平等|问题|挑战|需要|未来|差距|异质)/.test(b) ? 20 : 0);
      return bScore - aScore;
    });
  return titles[0] || `${cluster.type}：${[...cluster.tokens].slice(0, 3).join(' / ')}`;
}

function summaryForCluster(cluster, sourceCount, evidenceCount, singleSource) {
  const keywords = [...cluster.tokens].filter((token) => (
    /[一-鿿]/.test(token) ? token.length >= 2 : token.length >= 4
  )).slice(0, 6).join('、');
  let summary = `该缺口由 ${sourceCount} 篇文献的局限 / 未来方向句聚类得到；关键词：${keywords || '未提取'}。`;
  if (singleSource) summary += ' 该缺口仅有单篇文献的明确局限，证据等级为 C。';
  summary += `（${sourceCount} 篇来源，${evidenceCount} 条已验证 quote）`;
  return summary;
}

function analyzeGaps(papers, options = {}) {
  const onStage = typeof options.onStage === 'function' ? options.onStage : () => {};
  const stats = {
    candidateCount: 0,
    verifiedCandidateCount: 0,
    unverifiedDropped: 0,
    unclassifiedDropped: 0,
    noisyDropped: 0,
    singleSourceDropped: 0,
    clusterCount: 0,
    gapCount: 0,
    evidenceCount: 0,
    directionMatched: 0,
    directionNote: null
  };

  onStage('analyzing', 74);

  const candidatePool = [];
  for (const paper of papers) {
    const candidates = paper.extract.limitationsCandidates || [];
    for (const candidate of candidates) {
      stats.candidateCount += 1;
      const quote = candidate.quote.replace(/\s+/g, ' ').trim();
      if (!verifyQuote(quote, paper.doc.fullText)) {
        stats.unverifiedDropped += 1;
        continue;
      }
      if (isNoisyQuote(quote)) {
        stats.noisyDropped += 1;
        continue;
      }
      const classification = classifyCandidate(quote);
      if (!classification) {
        stats.unclassifiedDropped += 1;
        continue;
      }
      stats.verifiedCandidateCount += 1;
      const tokens = new Set(tokenize(`${quote} ${candidate.section || ''}`));
      candidatePool.push({
        paperId: paper.id,
        paperLabel: paper.label,
        filename: paper.filename,
        quote,
        normalized: normalizeForMatch(quote),
        section: candidate.section,
        sectionKind: candidate.sectionKind,
        paragraph: candidate.paragraph,
        page: candidate.page,
        explicit: Boolean(candidate.explicit),
        sourceType: candidate.sourceType || 'limitation',
        type: classification.type,
        tokens,
        context: paragraphContext(paper, candidate)
      });
    }
  }

  const clusters = [];
  for (const candidate of candidatePool) {
    let cluster = clusters.find((item) => (
      item.type === candidate.type
      && jaccard(item.tokens, candidate.tokens) >= 0.10
    ));
    if (!cluster) {
      cluster = {
        type: candidate.type,
        tokens: new Set(candidate.tokens),
        candidates: []
      };
      clusters.push(cluster);
    } else {
      for (const token of candidate.tokens) cluster.tokens.add(token);
    }
    cluster.candidates.push(candidate);
  }
  stats.clusterCount = clusters.length;

  onStage('verifying', 82);

  const directionTokens = new Set(tokenize(options.direction || ''));
  const gaps = [];

  for (const cluster of clusters) {
    const verified = [];
    const seenQuotes = new Set();
    for (const candidate of cluster.candidates) {
      if (seenQuotes.has(candidate.normalized)) continue;
      seenQuotes.add(candidate.normalized);
      verified.push(candidate);
    }

    if (!verified.length) continue;

    // 代表句决定标题与首条证据，保证“标题—原文”对齐。
    const representative = verified.slice().sort((a, b) => (
      Number(b.explicit) - Number(a.explicit) || b.quote.length - a.quote.length
    ))[0];
    const aligned = verified.filter((item) => (
      item === representative || jaccard(item.tokens, representative.tokens) >= 0.10
    ));

    const distinctPapers = new Set(aligned.map((item) => item.paperId));
    const explicitPapers = new Set(aligned.filter((item) => item.explicit).map((item) => item.paperId));

    let strength;
    let singleSource = false;
    if (distinctPapers.size >= 2) {
      strength = explicitPapers.size >= 2 ? 'A' : 'B';
    } else if (distinctPapers.size === 1 && aligned.some((item) => item.explicit)) {
      strength = 'C';
      singleSource = true;
    } else {
      stats.singleSourceDropped += 1;
      continue;
    }

    const title = titleFromQuote(representative.quote)
      || `${cluster.type}：${[...cluster.tokens].slice(0, 3).join(' / ')}`;

    const paperMap = new Map(papers.map((paper) => [paper.id, paper]));
    const selected = [representative];
    const seenPapers = new Set([representative.paperId]);
    for (const candidate of aligned) {
      if (seenPapers.has(candidate.paperId)) continue;
      seenPapers.add(candidate.paperId);
      selected.push(candidate);
    }
    for (const candidate of aligned) {
      if (selected.length >= 8) break;
      if (!selected.includes(candidate)) selected.push(candidate);
    }
    const evidence = selected
      .slice(0, 8)
      .map((candidate) => buildEvidence(candidate, paperMap.get(candidate.paperId), strength));

    const summary = summaryForCluster(cluster, distinctPapers.size, evidence.length, singleSource);

    const sources = [...distinctPapers].map((paperId) => {
      const paper = paperMap.get(paperId);
      return {
        paperId,
        label: paper ? paper.label : paperId,
        filename: paper ? paper.filename : ''
      };
    });

    const keywords = [...cluster.tokens].slice(0, 10);
    let directionBoost = 0;
    let directionRelevant = false;
    if (directionTokens.size) {
      let overlap = 0;
      for (const token of keywords) {
        if (directionTokens.has(token)) overlap += 1;
      }
      if (overlap > 0) {
        directionRelevant = true;
        directionBoost = Math.min(40, overlap * 8);
      }
    }

    gaps.push({
      type: cluster.type,
      strength,
      title,
      summary,
      sourceCount: distinctPapers.size,
      sources,
      keywords,
      singleSource,
      directionRelevant,
      evidence,
      _score: ({ A: 3, B: 2, C: 1 }[strength] * 1000)
        + distinctPapers.size * 100
        + evidence.length * 10
        + explicitPapers.size * 5
        + directionBoost
    });
  }

  gaps.sort((a, b) => {
    if (b._score !== a._score) return b._score - a._score;
    return a.title.localeCompare(b.title, 'zh-CN');
  });

  let evidenceCounter = 1;
  gaps.forEach((gap, index) => {
    gap.id = `G${index + 1}`;
    gap.rank = index + 1;
    gap.top = index < 5;
    gap.aiLabel = 'AI 生成，需核验';
    gap.evidence.forEach((item) => {
      item.id = `E${evidenceCounter}`;
      evidenceCounter += 1;
      item.gapId = gap.id;
    });
    gap.evidenceIds = gap.evidence.map((item) => item.id);
    delete gap._score;
  });

  stats.gapCount = gaps.length;
  stats.evidenceCount = evidenceCounter - 1;
  if (directionTokens.size) {
    const matched = gaps.filter((gap) => gap.directionRelevant).length;
    stats.directionMatched = matched;
    stats.directionNote = matched > 0
      ? `研究方向已用于排序加权（${matched} 条缺口命中关键词）；证据规则不变。`
      : '研究方向与候选缺口关键词没有匹配；已按全量结果呈现，建议检查关键词语言或放宽研究方向。';
  }

  return { gaps, stats };
}

module.exports = {
  analyzeGaps,
  tokenize,
  TYPE
};
