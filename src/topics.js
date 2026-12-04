'use strict';

/**
 * 选题生成：把已验证缺口转化为可执行选题。
 * 每条选题关联一个主缺口（primaryGapId），2 条选题来自不同缺口。
 * 可行性 5 维：数据可得性、方法可行性、范围/时间、伦理/访问、理论契合。
 */

const DIMENSIONS = ['数据可得性', '方法可行性', '范围/时间', '伦理/访问', '理论契合'];

function dimension(label, score, reason) {
  return { label, score, reason };
}

function makeTopic({ id, primary, linked, title, researchQuestion, valueInnovation, dataMethod, theoryFramework, feasibility }) {
  const linkedGaps = linked.filter(Boolean);
  const evidenceIds = [...new Set(linkedGaps.flatMap((gap) => gap.evidenceIds || []))];
  return {
    id,
    title,
    primaryGapId: primary.id,
    linkedGaps: linkedGaps.map((gap) => gap.id),
    linkedGapTitles: linkedGaps.map((gap) => ({ id: gap.id, title: gap.title })),
    researchQuestion,
    valueInnovation,
    feasibility,
    dataMethod,
    theoryFramework,
    status: '待验证',
    evidenceIds,
    aiLabel: 'AI 生成，需核验'
  };
}

function fallbackFeasibility(type) {
  if (type === '结论冲突') {
    return [
      dimension('数据可得性', 3, '需要覆盖不同群体或案例，样本获取有难度。'),
      dimension('方法可行性', 4, '跨案例比较与过程追踪方法成熟。'),
      dimension('范围/时间', 3, '多案例访谈与文本分析需要 4–6 个月。'),
      dimension('伦理/访问', 4, '以访谈与公开文本为主，伦理风险可控。'),
      dimension('理论契合', 3, '需要把冲突转化为可检验的调节机制。')
    ];
  }
  if (type === '理论缺口') {
    return [
      dimension('数据可得性', 4, '以既有文献与概念分析为主，数据获取压力较小。'),
      dimension('方法可行性', 4, '概念分析与比较案例可执行。'),
      dimension('范围/时间', 4, '适合在课程周期内完成。'),
      dimension('伦理/访问', 4, '以公开文献为主，伦理风险低。'),
      dimension('理论契合', 4, '直接回应理论缺口。')
    ];
  }
  if (type === '情境/人群缺口') {
    return [
      dimension('数据可得性', 3, '目标群体样本需要滚雪球或机构招募。'),
      dimension('方法可行性', 4, '半结构访谈与比较案例成熟。'),
      dimension('范围/时间', 3, '访谈与转录需要 3–6 个月。'),
      dimension('伦理/访问', 3, '需要知情同意并保护参与者隐私。'),
      dimension('理论契合', 3, '需说明群体选择与理论机制的关系。')
    ];
  }
  return [
    dimension('数据可得性', 3, '需要补充纵向数据或多案例材料。'),
    dimension('方法可行性', 4, '访谈、追踪日记与比较案例可执行。'),
    dimension('范围/时间', 3, '追踪周期与课程周期存在张力。'),
    dimension('伦理/访问', 3, '需要知情同意与数据脱敏。'),
    dimension('理论契合', 3, '需要把方法改进与理论问题连接起来。')
  ];
}

function genericTopic(gap, related, id, direction = '') {
  const type = gap.type;
  const dataMethod = type === '方法缺口'
    ? '补充纵向 / 追踪数据或多案例比较；明确识别策略、样本边界与稳健性检验。'
    : type === '理论缺口'
      ? '概念分析 + 比较案例或过程追踪；明确核心概念的操作化，避免把概念差异当作经验结论。'
      : type === '结论冲突'
        ? '跨群体 / 跨案例比较 + 过程追踪；识别调节变量与边界条件，解释相反结论。'
        : '目标群体半结构访谈 20–30 人 + 比较案例；采用分层或滚雪球抽样。';
  const theory = type === '理论缺口'
    ? '以与缺口相关的既有理论为基础，明确核心概念、机制与边界条件；避免直接套用不相关领域的框架。'
    : type === '结论冲突'
      ? '以冲突双方的理论预设为起点，把差异转化为可检验的机制假设。'
      : '以与缺口相关的理论传统为基础，连接经验证据与机制解释。';
  const scope = direction ? `在「${direction}」范围内` : '在该主题范围内';
  return makeTopic({
    id,
    primary: gap,
    linked: [gap, related],
    title: `围绕「${gap.title}」的研究设计`,
    researchQuestion: `${scope}，如何围绕「${gap.title}」设计一项可检验的研究？哪些机制、条件或群体差异需要被检验？`,
    valueInnovation: `回应 ${gap.sourceCount || 1} 篇文献共同指出的局限；把「${gap.title}」转化为可检验问题，并保留从缺口到原文证据的追溯链。`,
    dataMethod,
    theoryFramework: theory,
    feasibility: fallbackFeasibility(type)
  });
}

function generateTopics(gaps, options = {}) {
  if (!Array.isArray(gaps) || gaps.length < 2) return [];
  const direction = String(options.direction || '').trim();
  const topics = [];
  const usedPrimary = new Set();

  for (const gap of gaps) {
    if (topics.length >= 2) break;
    if (usedPrimary.has(gap.id)) continue;
    const related = gaps.find((item) => item.id !== gap.id && item.type !== gap.type)
      || gaps.find((item) => item.id !== gap.id);
    const topic = genericTopic(gap, related, `T${topics.length + 1}`, direction);
    if (!topic) continue;
    usedPrimary.add(gap.id);
    topics.push(topic);
  }

  for (const topic of topics) {
    topic.aiLabel = 'AI 生成，需核验';
    topic.dimensions = DIMENSIONS.slice();
  }
  return topics;
}

module.exports = {
  generateTopics,
  DIMENSIONS
};
