'use strict';

/**
 * 单篇文献结构化抽取（规则启发式）。
 * 字段：研究问题、理论 / 框架、方法、样本、结论、局限 / 未来方向。
 * 缺失一律标「未提取」，不生成原文中没有的内容。
 */

const { splitSentences, normalizeForMatch, truncate } = require('./pdf');

const NOT_FOUND = '未提取';

const PATTERNS = {
  researchQuestion: /(research question|this (?:study|paper|article|review) (?:examines|investigates|explores|asks|aims|analyses|analyzes|maps|reviews)|we (?:examine|investigate|explore|ask|argue|analyse|analyze)|the (?:aim|purpose|objective) of this (?:study|paper|article)|本文|本研究|研究问题|旨在|考察|探讨|分析)/i,
  theory: /(theor(?:y|ies|etical)|framework|conceptual|perspective|lens|model of|理论|框架|视角|范式)/i,
  method: /(interview|survey|questionnaire|ethnograph|case study|content analysis|discourse analysis|mixed[- ]method|qualitative|quantitative|sample of|participants|data (?:were|was) collected|fieldwork|conceptual review|scoping review|方法|访谈|问卷|民族志|案例|内容分析|样本|数据收集)/i,
  sample: /((?:\d[\d,]*)\s*(?:participants|workers|respondents|interviewees|informants|drivers|teachers|designers|users|cases|surveys|articles|papers|documents|studies|couriers))\b|(\b\d[\d,]*\s+(?:semi-structured\s+)?interviews?\b)|(sample\s+(?:of|size|comprised|included|consisted))|((?:样本|访谈|调查).{0,12}\d)/i,
  findings: /(find|finds|found|show|shows|suggest|suggests|reveal|reveals|indicate|indicates|demonstrate|results|evidence|发现|表明|显示|结果显示|揭示)/i,
  limitation: /(limitation|limitations|limited|future research|future studies|further research|further studies|remains? (?:unclear|understudied|unknown|contested)|little (?:is )?known|has received little|have received little|understudied|underexplored|neglected|not (?:yet )?(?:been )?(?:examined|explored|addressed|studied)|scarce|few studies|insufficient|inadequate|lack(?:s|ing)?|need(?:ed)? for (?:future|more)|should (?:adopt|examine|explore|use|investigate|integrate|extend|clarify|operationalize|disentangle)|call for|warrant(?:s)? (?:further|future)|局限|不足|尚未|缺乏|有待|未来研究|进一步研究|需要进一步|本文的不足|研究不足|未能|无法|空白|尚不清楚|尚未形成)/i,
  conflict: /(结论|结果|研究|文献|证据|发现)[^。；;]{0,24}(相反|矛盾|冲突|分歧|不一致)|(相反|矛盾|冲突|分歧|不一致)[^。；;]{0,24}(结论|结果|研究|文献|证据|发现)/i
};

function pickSentence(sentences, regex, preferredKinds, excludeKinds = []) {
  const kinds = [...new Set([
    ...preferredKinds,
    'abstract',
    'intro',
    'lit',
    'theory',
    'method',
    'results',
    'discussion',
    'conclusion',
    'limitations',
    'other'
  ])];
  for (const kind of kinds) {
    if (excludeKinds.includes(kind)) continue;
    for (const sentence of sentences) {
      if (sentence.sectionKind !== kind) continue;
      if (regex.test(sentence.text)) return sentence;
    }
  }
  return null;
}

function firstInKinds(sentences, kinds, minLength = 40) {
  for (const kind of kinds) {
    for (const sentence of sentences) {
      if (sentence.sectionKind === kind && sentence.text.length >= minLength) {
        return sentence;
      }
    }
  }
  return null;
}

function fieldValue(sentence) {
  return sentence ? truncate(sentence.text, 700) : NOT_FOUND;
}

function extractPaper(doc, filename = '') {
  const sentences = [];
  for (const paragraph of doc.paragraphs) {
    if (paragraph.sectionKind === 'references' || paragraph.sectionKind === 'appendix') continue;
    for (const text of splitSentences(paragraph.text)) {
      const normalized = normalizeForMatch(text);
      if (normalized.length < 8) continue;
      sentences.push({
        text,
        normalized,
        section: paragraph.section,
        sectionKind: paragraph.sectionKind,
        paragraph: paragraph.paragraph,
        page: paragraph.page,
        explicit: paragraph.sectionKind === 'limitations'
      });
    }
  }

  let researchQuestion = pickSentence(sentences, PATTERNS.researchQuestion, ['abstract', 'intro'], ['limitations']);
  if (!researchQuestion) {
    researchQuestion = firstInKinds(sentences, ['abstract'], 40);
  }

  const theory = pickSentence(sentences, PATTERNS.theory, ['theory', 'lit'], ['limitations']);
  const method = pickSentence(sentences, PATTERNS.method, ['method', 'abstract'], ['limitations'])
    || firstInKinds(sentences, ['method'], 30);
  const sample = pickSentence(sentences, PATTERNS.sample, ['method', 'abstract'], ['limitations']);
  const findings = pickSentence(sentences, PATTERNS.findings, ['results', 'discussion', 'conclusion', 'abstract'], ['limitations'])
    || firstInKinds(sentences, ['results', 'discussion', 'conclusion', 'abstract'], 40);

  const limitationCandidates = [];
  const seen = new Set();
  for (const sentence of sentences) {
    if (sentence.sectionKind === 'references' || sentence.sectionKind === 'appendix') continue;
    const inLimitSection = sentence.sectionKind === 'limitations';
    const strongLimitation = PATTERNS.limitation.test(sentence.text);
    const conflictCue = PATTERNS.conflict.test(sentence.text);
    const futureConclusion = sentence.sectionKind === 'conclusion'
      && /future|should|need|call for|未来|进一步|需要/i.test(sentence.text);
    const explicit = inLimitSection || strongLimitation;
    if (!inLimitSection && !strongLimitation && !conflictCue) continue;
    if (sentence.normalized.length < 16) continue;
    if (seen.has(sentence.normalized)) continue;
    seen.add(sentence.normalized);
    limitationCandidates.push({
      quote: sentence.text,
      section: sentence.section,
      sectionKind: sentence.sectionKind,
      paragraph: sentence.paragraph,
      page: sentence.page,
      explicit,
      sourceType: 'limitation'
    });
  }

  limitationCandidates.sort((a, b) => {
    const explicitDiff = Number(b.explicit) - Number(a.explicit);
    if (explicitDiff !== 0) return explicitDiff;
    return b.quote.length - a.quote.length;
  });
  const topCandidates = limitationCandidates.slice(0, 12);

  const limitsValue = topCandidates.length
    ? truncate(topCandidates.slice(0, 2).map((item) => item.quote).join(' '), 700)
    : NOT_FOUND;

  const fields = {
    research_question: {
      value: fieldValue(researchQuestion),
      status: researchQuestion ? '已抽取' : NOT_FOUND
    },
    theory: {
      value: fieldValue(theory),
      status: theory ? '已抽取' : NOT_FOUND
    },
    method: {
      value: fieldValue(method),
      status: method ? '已抽取' : NOT_FOUND
    },
    sample: {
      value: fieldValue(sample),
      status: sample ? '已抽取' : NOT_FOUND
    },
    findings: {
      value: fieldValue(findings),
      status: findings ? '已抽取' : NOT_FOUND
    },
    limitations: {
      value: limitsValue,
      status: topCandidates.length ? '已抽取' : NOT_FOUND
    }
  };

  const extractedCount = Object.values(fields).filter((item) => item.status !== NOT_FOUND).length;

  return {
    filename,
    metadata: {
      ...doc.metadata,
      title: doc.metadata.title || NOT_FOUND,
      authors: doc.metadata.authors || NOT_FOUND,
      year: doc.metadata.year || NOT_FOUND
    },
    fields,
    extractedCount,
    limitationsCandidates: topCandidates,
    sentences
  };
}

module.exports = {
  extractPaper,
  NOT_FOUND
};
