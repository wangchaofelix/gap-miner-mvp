'use strict';

/**
 * 服务端示例语料生成。
 * - normal：20 篇英文文本型 PDF，含明确局限 / 未来方向，用于演示完整路线。
 * - sparse：10 篇高度同质、无明确局限的 PDF，用于演示「证据不足」。
 * - allfail：5 个真实会失败的 PDF / 文件，用于演示失败清单。
 *
 * 示例语料由 pdfkit 生成，随后与用户上传文件走完全相同的解析与证据校验管线。
 * 示例内容为程序生成的演示文本，不代表真实文献结论。
 */

const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');

const DEMO_DIRECTION = '平台经济中的数字劳动与劳动者主体性 / platform labour, digital labour, worker subjectivity';

const REFS_A = [
  'Chen, W. (2019). Platform work and everyday practice. Journal of Labour Studies, 12(2), 45-67.',
  'Zhao, L. (2020). Algorithms at work. Work, Technology and Society, 8(1), 1-22.'
];
const REFS_B = [
  'Li, N. (2021). Time and control in platform work. Journal of Contemporary Work, 15(3), 88-110.',
  'Wang, L. (2020). Worker voice in the gig economy. Platform Studies, 4(2), 30-52.'
];

const NORMAL_PAPERS = [
  {
    slug: 'algorithmic-management-riders',
    title: 'Algorithmic Management and Everyday Resistance among Food Delivery Riders',
    authors: 'Wei Chen and Lin Zhao',
    year: 2021,
    abstract: 'This study examines how food delivery riders respond to algorithmic management in urban China. Drawing on 32 semi-structured interviews, we find that riders develop everyday forms of resistance, including route detours and collective information sharing. These practices reshape, but do not overturn, platform control.',
    intro: 'Platform-mediated delivery work has expanded rapidly, yet the everyday agency of riders remains poorly understood. This article asks how riders interpret and respond to algorithmic scheduling in their daily work. Understanding these practices is important because platform control is often studied through aggregate outcomes rather than everyday experience.',
    lit: 'Prior research on platform labour has documented the controlling effects of algorithms. Less attention has been paid to the temporal and relational dimensions of resistance. Studies of service work show that workers often reclaim discretion through small, situated practices.',
    method: 'We conducted 32 semi-structured interviews with food delivery riders in two Chinese cities between 2020 and 2021. Participants were recruited through local rider communities and snowball sampling. Interviews lasted 60 to 90 minutes and were analysed thematically.',
    findings: 'Riders commonly detour from recommended routes to avoid traffic and to reclaim control over time. They also share information about algorithmic traps in online groups, which allows them to coordinate responses. These practices produce a fragile sense of autonomy within platform control.',
    discussion: 'Our findings suggest that resistance is not limited to collective mobilization. It also takes everyday, relational forms that are embedded in the labour process. This perspective helps explain why platform control is never complete.',
    limitations: 'A key limitation of this study is its cross-sectional design, which cannot capture how rider resistance changes over time. Future research should adopt longitudinal designs to trace these dynamics.'
  },
  {
    slug: 'time-discipline-ride-hailing',
    title: 'The Time Discipline of Platform Work: Evidence from Ride-Hailing Drivers',
    authors: 'Na Li',
    year: 2022,
    abstract: 'This article investigates how algorithmic scheduling shapes the working time of ride-hailing drivers. Using a survey of 412 drivers, we show that algorithmic control compresses temporal autonomy while producing new forms of waiting labour.',
    intro: 'Time has become a central terrain of platform control. This study asks how algorithmic dispatch shapes drivers experience of working time and autonomy.',
    lit: 'Platform studies have examined surveillance and rating systems, but the temporal organization of work remains less understood. Labour process research suggests that control over time is a key mechanism of subordination.',
    method: 'A cross-sectional survey of 412 ride-hailing drivers was conducted in 2021. The questionnaire measured schedule control, waiting time, and perceived autonomy. Regression models examined the association between algorithmic scheduling and autonomy.',
    findings: 'Drivers who rely more heavily on platform scheduling report lower perceived autonomy. Waiting time emerges as a central mechanism linking algorithmic dispatch to the experience of time pressure. The findings suggest that flexibility and control coexist in platform work.',
    discussion: 'The study contributes to debates on algorithmic management by showing how time discipline operates through mundane scheduling practices.',
    limitations: 'The cross-sectional survey design limits causal inference about how algorithmic control shapes driver autonomy over time. Longitudinal panel data are needed in future research.'
  },
  {
    slug: 'gig-wellbeing-panel',
    title: 'Gig Work and Worker Well-Being: A Two-Wave Panel Study of Couriers',
    authors: 'Min Zhang and Hui Liu',
    year: 2023,
    abstract: 'This study examines changes in the well-being of couriers over a six-month period. A two-wave panel survey of 268 couriers shows that income volatility is associated with declining mental health.',
    intro: 'The well-being consequences of gig work remain contested. This study asks whether income volatility and schedule instability predict changes in couriers mental health.',
    lit: 'Existing research on gig work and well-being relies mainly on cross-sectional data. Panel evidence is scarce, especially in delivery work.',
    method: 'We conducted a two-wave panel survey of 268 couriers, with a six-month interval. Well-being was measured using a validated scale. Fixed-effects models were used to estimate within-person change.',
    findings: 'Income volatility is associated with declining mental health across the two waves. Schedule instability amplifies this association. The results are robust to controls for platform tenure and working hours.',
    discussion: 'The findings show that the well-being effects of gig work unfold over time and cannot be reduced to a single snapshot.',
    limitations: 'Although this study uses a two-wave panel, the six-month interval is too short to observe long-term career trajectories. Future studies should extend the observation window and combine panel data with qualitative interviews.'
  },
  {
    slug: 'platform-voice-mixed-methods',
    title: 'Digital Labour Platforms and Worker Voice: A Mixed-Methods Study',
    authors: 'Lei Wang',
    year: 2020,
    abstract: 'This article examines how platform workers express voice. Combining a survey of 520 workers with 18 interviews, we find that formal voice channels remain weak.',
    intro: 'Worker voice is a central question for platform governance. This study asks how platform workers raise concerns and what channels they use.',
    lit: 'Research on worker voice has focused on traditional employment. Platform work challenges existing assumptions about collective representation.',
    method: 'The study combines a survey of 520 platform workers with 18 semi-structured interviews. Survey data were analysed using descriptive statistics and regression models. Interviews were coded thematically.',
    findings: 'Formal voice channels remain weak, and workers rely on informal peer networks. Workers who depend on a single platform report the lowest sense of voice.',
    discussion: 'Platform governance needs to account for the informal and fragmented nature of worker voice.',
    limitations: 'The sample is drawn from a single platform, which limits causal identification and generalization. Future research should use longitudinal, multi-platform designs with larger samples.'
  },
  {
    slug: 'invisible-tutors',
    title: 'Invisible Tutors: The Labour Process of Online Education Teachers',
    authors: 'Ning Zhou',
    year: 2023,
    abstract: 'This study examines the labour process of online education teachers. Drawing on 28 interviews, we show that teachers perform extensive emotional and invisible labour to sustain student engagement.',
    intro: 'Online education has expanded the platform workforce, yet teachers labour remains under-examined. This study asks how online teachers experience platform control and emotional labour.',
    lit: 'Platform labour research has focused on delivery and transport work. Knowledge workers such as teachers are rarely studied through a labour process lens.',
    method: 'We conducted 28 semi-structured interviews with online education teachers. Participants were recruited through teacher communities and snowball sampling. Interviews were analysed using thematic coding.',
    findings: 'Teachers perform extensive emotional labour to sustain student engagement. Platform ratings and parent reviews intensify this labour. Teachers describe their work as both flexible and invisible.',
    discussion: 'The findings extend platform labour research to knowledge workers and highlight the role of emotional labour.',
    limitations: 'Existing platform labour research has focused overwhelmingly on food delivery riders, while online education teachers remain understudied. Future research should examine knowledge workers across different platforms.'
  },
  {
    slug: 'crowdwork-designers',
    title: 'Crowdwork and Creative Identity: Designers on Freelance Platforms',
    authors: 'Ke Li',
    year: 2022,
    abstract: 'This article investigates how designers construct professional identity on crowdwork platforms. Based on 26 interviews, we find that platform ratings and client reviews shape creative self-understanding.',
    intro: 'Crowdwork platforms have transformed creative labour. This article explores how designers interpret their professional identity in a context of continuous evaluation.',
    lit: 'Research on creative labour has examined autonomy and precarity, but crowdwork platforms introduce new forms of visibility and evaluation.',
    method: 'We conducted 26 semi-structured interviews with designers working on freelance platforms. The sample was recruited through online communities. Data were analysed thematically.',
    findings: 'Designers construct identity through ratings, client reviews, and portfolio curation. Platform metrics become part of how designers understand their creative worth.',
    discussion: 'The study shows that creative identity is negotiated through platform metrics rather than being separate from them.',
    limitations: 'Crowdwork designers have received little attention, and we know little about how creative workers construct professional identity on platforms. Comparative studies with other platform workers are needed.'
  },
  {
    slug: 'gender-flexibility-gig',
    title: 'Gender, Flexibility, and Platform Work: Women Experiences in the Gig Economy',
    authors: 'Yu He',
    year: 2022,
    abstract: 'This study explores how women experience flexibility in gig work. Interviews with 30 women workers show that flexibility is both a resource and a source of precarity.',
    intro: 'Platform work is often presented as flexible work. This study asks how women workers experience and interpret that flexibility.',
    lit: 'Gender has been marginal in platform labour research. Existing studies rarely examine how care responsibilities shape platform work.',
    method: 'We conducted 30 semi-structured interviews with women gig workers across delivery, care, and creative platforms. Interviews were analysed using thematic analysis.',
    findings: 'Women experience flexibility as a resource for managing care responsibilities. At the same time, flexibility intensifies availability demands and income uncertainty.',
    discussion: 'The findings show that flexibility is gendered and cannot be understood apart from care work.',
    limitations: 'The gendered dimension of platform work remains understudied, especially in non-Western contexts. Future research should compare women workers across care, delivery, and creative platforms.'
  },
  {
    slug: 'platform-labour-global-south',
    title: 'Platform Labour in the Global South: A Scoping Review',
    authors: 'Ming Xu',
    year: 2021,
    abstract: 'This scoping review maps research on platform labour in the Global South. We identify 84 studies and find that evidence is concentrated in a small number of countries.',
    intro: 'Platform labour research has expanded globally, but its geographical distribution remains uneven. This review asks how research on the Global South is organized.',
    lit: 'Reviews of platform labour have focused on Europe and North America. Less is known about research in the Global South.',
    method: 'We conducted a scoping review of 84 studies published between 2010 and 2020. Studies were coded by country, sector, and method.',
    findings: 'Evidence is concentrated in a small number of countries, especially China and India. Informal work and migrant labour are central themes in the region.',
    discussion: 'The review shows that platform labour research needs stronger cross-national comparison.',
    limitations: 'Most studies focus on China and the United States, leaving platform labour in the Global South understudied. Cross-national comparative research is needed.'
  },
  {
    slug: 'beyond-labor-process-theory',
    title: 'Beyond Labor Process Theory: Subjectivity in Algorithmic Management',
    authors: 'Mo Chen',
    year: 2020,
    abstract: 'This conceptual article reviews theories of platform labour. It argues that labor process theory offers a powerful account of control but an incomplete account of subjectivity.',
    intro: 'Theoretical debates on platform labour have centered on control and resistance. This article asks how subjectivity can be theorized under algorithmic management.',
    lit: 'Labor process theory explains how management organizes work and secures compliance. Yet it says less about how workers form identities, aspirations, and forms of consent.',
    method: 'We conducted a conceptual review of 76 studies published between 2010 and 2020. The analysis focused on how theories of labour process and subjectivity are used to explain platform work.',
    findings: 'Most accounts treat subjectivity either as resistance or as consent. The theoretical mechanisms linking algorithmic management to subjectivity remain underdeveloped.',
    discussion: 'The article proposes that recognition theory and the sociology of algorithms can supplement labor process theory.',
    limitations: 'Most studies still explain platform labour through labor process theory, yet the theoretical mechanisms of worker subjectivity under algorithmic management remain underdeveloped. Future research should integrate recognition theory and the sociology of algorithms.'
  },
  {
    slug: 'subjectivity-trap',
    title: 'The Subjectivity Trap: Consent and Resistance in Platform Work',
    authors: 'Xiao Sun',
    year: 2023,
    abstract: 'This article examines consent and resistance in platform work. It argues that existing frameworks oscillate between passive and autonomous images of workers.',
    intro: 'Debates on platform labour often portray workers as either controlled or autonomous. This article asks how a more nuanced account of subjectivity can be built.',
    lit: 'The literature on consent emphasizes how workers actively participate in their own subordination. The literature on resistance emphasizes everyday agency.',
    method: 'We conducted a conceptual analysis of 58 qualitative studies. The analysis focused on how subjectivity is defined and explained.',
    findings: 'Existing accounts oscillate between passive and autonomous images of workers. This oscillation limits the explanatory power of current frameworks.',
    discussion: 'A relational account of subjectivity is needed to capture how consent and resistance coexist.',
    limitations: 'Existing theoretical frameworks treat platform workers either as passive objects of algorithmic control or as fully autonomous agents. A more nuanced theory of subjectivity is needed.'
  },
  {
    slug: 'what-is-digital-labour',
    title: 'What Is Digital Labour? Conceptual Ambiguities in Platform Studies',
    authors: 'Tong Wu',
    year: 2019,
    abstract: 'This article examines conceptual ambiguity in platform studies. It argues that digital labour and platform labour are often used interchangeably without clear definitions.',
    intro: 'Concepts organize research. This article asks how the concepts of digital labour and platform labour are defined and used.',
    lit: 'Platform studies draw on multiple traditions, including labour process theory, media studies, and science and technology studies. These traditions define digital labour differently.',
    method: 'We conducted a conceptual review of 64 articles published between 2008 and 2018. Articles were coded for definitions and operationalizations.',
    findings: 'Many articles use digital labour and platform labour interchangeably. Few provide explicit definitions or measurement strategies.',
    discussion: 'Conceptual clarity is a precondition for cumulative research.',
    limitations: 'Scholars use digital labour and platform labour interchangeably, and there is no agreed operational definition. Future research should clarify and operationalize these concepts.'
  },
  {
    slug: 'measuring-algorithmic-control',
    title: 'Measuring Algorithmic Control: A Critical Review',
    authors: 'Qing Gu',
    year: 2022,
    abstract: 'This article reviews how algorithmic control is measured in platform studies. It finds that measures vary widely and often lack validation.',
    intro: 'Measurement shapes findings. This article asks how algorithmic control has been operationalized in quantitative research.',
    lit: 'Quantitative studies use indicators such as scheduling intensity, rating pressure, and surveillance. These indicators are rarely compared.',
    method: 'We reviewed 47 quantitative studies and coded their measures of algorithmic control. We assessed reliability and validity information.',
    findings: 'Current studies rely on inconsistent measures of algorithmic control. Few measures are validated across platforms or countries.',
    discussion: 'Comparable measurement is needed for cumulative evidence.',
    limitations: 'Current studies rely on inconsistent measures of algorithmic control, which makes findings difficult to compare. Conceptual clarification and validated measurement instruments are needed.'
  },
  {
    slug: 'flexibility-precarity-autonomy',
    title: 'Flexibility or Precarity? Ride-Hailing Drivers Autonomy Revisited',
    authors: 'Yifan Zhao',
    year: 2021,
    abstract: 'This article revisits the relationship between platform flexibility and worker autonomy. Drawing on 35 interviews with ride-hailing drivers, it finds that flexible schedules enhance temporal autonomy.',
    intro: 'Platforms present flexibility as a central benefit. This article asks how drivers experience flexibility in relation to autonomy.',
    lit: 'Debates on platform flexibility remain polarized. Some studies emphasize empowerment, while others emphasize control.',
    method: 'We conducted 35 semi-structured interviews with ride-hailing drivers. Interviews focused on scheduling, income, and family life. Data were analysed thematically.',
    findings: 'Platform flexibility enhances drivers temporal autonomy, allowing them to coordinate work with family life. Drivers describe the ability to log on and off as a meaningful form of control.',
    discussion: 'Flexibility can be experienced as autonomy when drivers have alternative income sources.',
    limitations: 'The literature remains divided on whether platform flexibility enhances or constrains worker autonomy. Future research should examine the conditions under which flexibility becomes control.'
  },
  {
    slug: 'algorithmic-control-illusion',
    title: 'Algorithmic Control and the Illusion of Flexibility',
    authors: 'Xiao Sun',
    year: 2023,
    abstract: 'This study examines the autonomy claims of gig platforms. Based on a survey of 480 workers and 20 interviews, it finds that algorithmic scheduling constrains autonomy.',
    intro: 'Flexibility is a central promise of gig platforms. This article asks whether that promise translates into autonomy.',
    lit: 'Critical platform studies argue that flexibility is accompanied by new forms of control. Empirical evidence remains mixed.',
    method: 'We combined a survey of 480 workers with 20 interviews. The survey measured schedule control and perceived autonomy. Interviews explored experiences of algorithmic scheduling.',
    findings: 'Algorithmic scheduling constrains workers autonomy, as the apparent flexibility requires constant availability and rapid response. The result is a form of control that operates through the promise of freedom.',
    discussion: 'Flexibility and control are not opposites; they can be mutually constitutive.',
    limitations: 'Studies report conflicting findings on flexibility and autonomy, and the mechanisms behind this contradiction remain unclear.'
  },
  {
    slug: 'autonomy-paradox',
    title: 'The Autonomy Paradox in Gig Work: A Comparative Study',
    authors: 'Feng Lin',
    year: 2020,
    abstract: 'This comparative study examines why gig workers experience autonomy differently. Using interviews with 40 workers across two platforms, we identify platform dependence as a moderating condition.',
    intro: 'Why does the same platform feature produce different experiences of autonomy? This study compares workers across platforms and income situations.',
    lit: 'The autonomy paradox refers to the coexistence of flexibility and dependence. Existing studies rarely compare worker groups within the same platform economy.',
    method: 'We conducted 40 interviews with workers across two gig platforms. The sample included full-time and part-time workers. Data were analysed using cross-case comparison.',
    findings: 'Workers with alternative income sources experience platform flexibility as autonomy, whereas dependent workers experience it as precarity. The same platform feature thus produces opposite outcomes.',
    discussion: 'Platform dependence is a key moderating condition for the autonomy effects of flexibility.',
    limitations: 'Few studies explain why platform flexibility produces opposite autonomy outcomes across worker groups; comparative research on moderating conditions is needed.'
  },
  {
    slug: 'transparency-appeal',
    title: 'Algorithmic Transparency and Appeal Mechanisms in Platform Work',
    authors: 'Jun Ma',
    year: 2024,
    abstract: 'This article examines algorithmic transparency and appeal mechanisms in platform work. Interviews with 24 workers and 6 platform staff show that appeal channels are perceived as inaccessible.',
    intro: 'Algorithmic decisions are rarely explained to workers. This article asks how transparency and appeal mechanisms shape workers sense of control.',
    lit: 'Platform governance research has examined transparency policies, but less is known about how workers use appeal channels.',
    method: 'We conducted 24 worker interviews and 6 interviews with platform staff. We also analysed published appeal rules. Data were analysed thematically.',
    findings: 'Workers rarely understand how algorithmic decisions are made, and appeal mechanisms are perceived as inaccessible. This opacity shapes workers sense of control over their daily work.',
    discussion: 'Transparency is not only a matter of information disclosure; it is also a matter of practical access.',
    limitations: 'The literature reports conflicting views on whether algorithmic transparency and appeal mechanisms moderate workers sense of autonomy. Future research should link platform governance to autonomy outcomes.'
  },
  {
    slug: 'digital-emotional-labour',
    title: 'Digital Labour and Emotional Labour: Blurred Boundaries',
    authors: 'Qing Gu',
    year: 2022,
    abstract: 'This article examines the relationship between digital labour and emotional labour. It argues that the two constructs are often conflated in platform studies.',
    intro: 'Platform work often involves both digital tasks and emotional engagement. This article asks how the boundary between digital and emotional labour should be drawn.',
    lit: 'Digital labour research emphasizes data and technology. Emotional labour research emphasizes interaction and affect. Platform work cuts across both.',
    method: 'We conducted a conceptual review of 52 studies. The analysis focused on definitions and measurement of digital and emotional labour.',
    findings: 'The two constructs are often conflated. This conflation produces inconsistent measurement across studies.',
    discussion: 'Disentangling the constructs would improve both theory and measurement.',
    limitations: 'Emotional labour and digital labour are often conflated, which produces inconsistent measurement across studies. Future research should disentangle these constructs.'
  },
  {
    slug: 'legal-identity-accountability',
    title: 'Platform Workers Legal Identity and Algorithmic Accountability',
    authors: 'Cheng Luo',
    year: 2020,
    abstract: 'This article examines the legal identity of platform workers and the accountability of algorithmic management. It argues that legal ambiguity weakens accountability.',
    intro: 'Platform workers occupy an ambiguous legal position. This article asks how legal identity shapes claims for algorithmic accountability.',
    lit: 'Labour law debates have focused on employment classification. Algorithmic accountability has emerged as a separate policy field.',
    method: 'We conducted a document analysis of 36 court cases and 14 policy documents. The analysis focused on how legal identity and accountability were framed.',
    findings: 'Platform workers legal identity remains ambiguous in most cases. Algorithmic accountability standards are rarely enforceable.',
    discussion: 'Legal ambiguity and algorithmic opacity reinforce each other.',
    limitations: 'Platform workers legal identity remains ambiguous, and algorithmic accountability lacks enforceable standards. Empirical research on appeal practices is scarce.'
  },
  {
    slug: 'organizing-platform-workers',
    title: 'Organizing Platform Workers: Evidence from Three Countries',
    authors: 'Shan Huang',
    year: 2023,
    abstract: 'This article compares efforts to organize platform workers in three countries. It finds that organizing strategies vary with legal and political contexts.',
    intro: 'Platform workers are often described as difficult to organize. This article asks how organizing strategies differ across countries.',
    lit: 'Research on platform worker organizing has grown, but comparative evidence remains limited.',
    method: 'We conducted 45 interviews with organizers and workers in three countries. We also analysed union documents and platform statements.',
    findings: 'Organizing strategies vary with legal and political contexts. Coalition building with civil society groups is common across cases.',
    discussion: 'Comparative research is needed to understand how context shapes platform worker agency.',
    limitations: 'Comparative evidence on platform worker organizing remains limited, and most studies focus on a single country. Cross-national research is needed.'
  },
  {
    slug: 'skill-formation-freelance',
    title: 'Skill Formation in Online Freelance Markets',
    authors: 'Ning Tang',
    year: 2021,
    abstract: 'This article explores how skills are formed and recognized in online freelance markets. Based on 24 interviews with designers and developers, it shows that platform reputation systems shape skill signals.',
    intro: 'Online freelance markets promise flexible access to work. This article asks how skills are formed and recognized in these markets.',
    lit: 'Research on skill formation has focused on firms and vocational training. Platform markets introduce new forms of evaluation and reputation.',
    method: 'We conducted 24 interviews with designers and developers working on online freelance platforms. Data were analysed thematically.',
    findings: 'Platform reputation systems shape skill signals. Workers invest in visible metrics and portfolio work to signal competence.',
    discussion: 'Skill formation in platform markets is shaped by reputational and algorithmic visibility.',
    limitations: 'Little is known about how skills are formed and recognized over time in online freelance markets. Longitudinal qualitative research is needed to follow workers across platform careers.'
  }
];

function sparsePaper(index) {
  const n = 300 + index * 17;
  return {
    slug: `sparse-task-allocation-${String(index + 1).padStart(2, '0')}`,
    title: `Platform Task Allocation and Worker Experience: Study ${index + 1}`,
    authors: `Demo Author ${index + 1}`,
    year: 2024,
    abstract: `This study examines how platform workers experience algorithmic task allocation. A survey of ${n} platform workers shows that task allocation is perceived as predictable and consistent with expectations. The findings describe worker experiences across delivery and online service sectors.`,
    intro: 'This study examines how platform workers experience algorithmic task allocation. It asks whether task allocation is perceived as predictable and fair. The study focuses on workers in delivery and online service sectors.',
    lit: 'Research on platform management has examined scheduling and ratings. Task allocation has received attention in studies of delivery and online freelance work. Prior studies describe how platforms assign tasks and adjust workloads.',
    method: `We conducted a cross-sectional survey of ${n} platform workers. The questionnaire measured task allocation, schedule regularity, and job satisfaction. Descriptive statistics and regression models were used.`,
    findings: 'Workers report that algorithmic task allocation is predictable and consistent with their expectations. Job satisfaction is associated with income stability and schedule regularity. The results are similar across the three platform sectors.',
    discussion: 'The study describes task allocation practices in platform work and their relation to worker experience. The findings provide descriptive evidence on platform management.',
    conclusion: 'The study describes task allocation practices in platform work. It provides descriptive evidence on worker experiences and platform management.'
  };
}

const SPARSE_PAPERS = Array.from({ length: 10 }, (_, index) => sparsePaper(index));

function sectionsFor(spec, sparse = false) {
  const sections = [
    { heading: 'Abstract', paragraphs: [spec.abstract] },
    { heading: '1. Introduction', paragraphs: [spec.intro] },
    { heading: '2. Literature Review', paragraphs: [spec.lit] },
    { heading: '3. Methods', paragraphs: [spec.method] },
    { heading: '4. Findings', paragraphs: [spec.findings] },
    { heading: '5. Discussion', paragraphs: [spec.discussion] }
  ];
  if (!sparse) {
    sections.push({ heading: '6. Limitations and Future Research', paragraphs: [spec.limitations] });
  } else {
    sections.push({ heading: '6. Conclusion', paragraphs: [spec.conclusion] });
  }
  sections.push({
    heading: 'References',
    paragraphs: [
      'Demo, A. (2020). Platform work: A review. Journal of Demo Studies, 1(1), 1-20.',
      'Example, B. (2021). Algorithms and work. Demo Review, 2(2), 21-40.'
    ]
  });
  return sections;
}

function writePdf(filePath, spec, sparse = false) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 56, bottom: 56, left: 56, right: 56 },
      info: {
        Title: spec.title,
        Author: spec.authors,
        CreationDate: new Date(2024, 0, 1)
      }
    });
    const stream = fs.createWriteStream(filePath);
    doc.pipe(stream);

    doc.font('Helvetica-Bold').fontSize(15).fillColor('#111111')
      .text(spec.title, { align: 'left', lineGap: 2 });
    doc.moveDown(0.35);
    doc.font('Helvetica').fontSize(9.5).fillColor('#444444')
      .text(`${spec.authors} | ${spec.year}`);
    doc.moveDown(0.5);

    for (const section of sectionsFor(spec, sparse)) {
      doc.moveDown(0.55);
      doc.font('Helvetica-Bold').fontSize(11.5).fillColor('#111111')
        .text(section.heading);
      doc.moveDown(0.25);
      doc.font('Helvetica').fontSize(9.5).fillColor('#222222');
      for (const paragraph of section.paragraphs) {
        doc.text(paragraph, { align: 'justify', lineGap: 2 });
        doc.moveDown(0.3);
      }
    }

    doc.end();
    stream.on('finish', () => resolve(filePath));
    stream.on('error', reject);
  });
}

function createBlankPdf(filePath) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4' });
    const stream = fs.createWriteStream(filePath);
    doc.pipe(stream);
    doc.addPage();
    doc.end();
    stream.on('finish', () => resolve(filePath));
    stream.on('error', reject);
  });
}

async function generateAllFail(dir) {
  const files = [];

  const corruptPath = path.join(dir, 'demo_allfail_01_corrupt.pdf');
  fs.writeFileSync(corruptPath, Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\nthis is not a valid pdf body\n%%EOF\n'));
  files.push({ filename: 'demo_allfail_01_corrupt.pdf', path: corruptPath, size: fs.statSync(corruptPath).size, mimetype: 'application/pdf' });

  const zeroPath = path.join(dir, 'demo_allfail_02_zero_bytes.pdf');
  fs.writeFileSync(zeroPath, Buffer.alloc(0));
  files.push({ filename: 'demo_allfail_02_zero_bytes.pdf', path: zeroPath, size: 0, mimetype: 'application/pdf' });

  const nonPdfPath = path.join(dir, 'demo_allfail_03_not_a_pdf.pdf');
  fs.writeFileSync(nonPdfPath, Buffer.from('This file is not a PDF. It is used to demonstrate server-side validation failure.\n'));
  files.push({ filename: 'demo_allfail_03_not_a_pdf.pdf', path: nonPdfPath, size: fs.statSync(nonPdfPath).size, mimetype: 'application/pdf' });

  const blankPath = path.join(dir, 'demo_allfail_04_blank_pages.pdf');
  await createBlankPdf(blankPath);
  files.push({ filename: 'demo_allfail_04_blank_pages.pdf', path: blankPath, size: fs.statSync(blankPath).size, mimetype: 'application/pdf' });

  // 有 PDF 文件头但正文 / 交叉引用损坏；解析会失败，或得到 0 页 / 无可提取文本。
  const truncatedPath = path.join(dir, 'demo_allfail_05_truncated.pdf');
  fs.writeFileSync(truncatedPath, Buffer.from(`%PDF-1.4\n${' '.repeat(2048)}\n%%EOF\n`));
  files.push({ filename: 'demo_allfail_05_truncated.pdf', path: truncatedPath, size: fs.statSync(truncatedPath).size, mimetype: 'application/pdf' });

  return files;
}

async function generateDemoCorpus(mode, dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (mode === 'allfail') return generateAllFail(dir);

  const sparse = mode === 'sparse';
  const specs = sparse ? SPARSE_PAPERS : NORMAL_PAPERS;
  const prefix = sparse ? 'demo_sparse' : 'demo_normal';
  const files = [];

  for (let index = 0; index < specs.length; index += 1) {
    const spec = specs[index];
    const filename = `${prefix}_${String(index + 1).padStart(2, '0')}_${spec.slug}.pdf`;
    const filePath = path.join(dir, filename);
    await writePdf(filePath, spec, sparse);
    files.push({
      filename,
      path: filePath,
      size: fs.statSync(filePath).size,
      mimetype: 'application/pdf'
    });
  }
  return files;
}

module.exports = {
  generateDemoCorpus,
  DEMO_DIRECTION,
  NORMAL_PAPERS,
  SPARSE_PAPERS
};
