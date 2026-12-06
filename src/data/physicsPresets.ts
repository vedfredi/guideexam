export type ApprovedSubject = string;

export const DEFAULT_COURSES = [
  "JEE Main",
  "JEE Advanced",
  "NEET",
] as const;

export const DEFAULT_SUBJECTS = [
  "Physics",
  "Mathematics",
  "Chemistry",
] as const;

export const PHYSICS_TOPICS = [
  "Physics and Measurement",
  "Kinematics",
  "Laws of Motion",
  "Work, Energy and Power",
  "Rotational Motion",
  "Gravitation",
  "Properties of Solids and Liquids",
  "Thermodynamics",
  "Kinetic Theory of Gases",
  "Oscillations and Waves",
  "Electrostatics",
  "Current Electricity",
  "Magnetic Effects of Current and Magnetism",
  "Electromagnetic Induction and Alternating Currents",
  "Electromagnetic Waves",
  "Optics",
  "Dual Nature of Matter and Radiation",
  "Atoms and Nuclei",
  "Electronic Devices",
  "Experimental Skills",
] as const;

export const MATHEMATICS_TOPICS = [
  "Sets, Relations and Functions",
  "Complex Numbers and Quadratic Equations",
  "Matrices and Determinants",
  "Permutations and Combinations",
  "Binomial Theorem and its Simple Applications",
  "Sequence and Series",
  "Limit, Continuity and Differentiability",
  "Integral Calculus",
  "Differential Equations",
  "Coordinate Geometry",
  "Three Dimensional Geometry",
  "Vector Algebra",
  "Statistics and Probability",
  "Trigonometry",
] as const;

export const APPROVED_TOPICS = [
  ...PHYSICS_TOPICS,
  ...MATHEMATICS_TOPICS,
] as const;

export type PhysicsTopic = (typeof PHYSICS_TOPICS)[number];
export type MathematicsTopic = (typeof MATHEMATICS_TOPICS)[number];
export type ApprovedTopic = string;
export type DifficultyLevel = "Easy" | "Medium" | "Hard";
export type DifficultyMode = "Easy" | "Medium" | "Hard" | "Mixed 20/60/20";
export type DiagramFormat = "svg" | "png";
export type LanguageMode = "en" | "en+hi";

export interface CatalogChapterItem {
  id: string;
  course: string;
  subject: string;
  chapter: string;
  code?: string;
  defaultHardSetSize?: number;
  builtIn?: boolean;
  createdBy?: string;
  createdAt?: string;
}

export const MATHEMATICS_TOPIC_CODES: Record<MathematicsTopic, string> = {
  "Sets, Relations and Functions": "MA-MCQ-01",
  "Complex Numbers and Quadratic Equations": "MA-MCQ-02",
  "Matrices and Determinants": "MA-MCQ-03",
  "Permutations and Combinations": "MA-MCQ-04",
  "Binomial Theorem and its Simple Applications": "MA-MCQ-05",
  "Sequence and Series": "MA-MCQ-06",
  "Limit, Continuity and Differentiability": "MA-MCQ-07",
  "Integral Calculus": "MA-MCQ-08",
  "Differential Equations": "MA-MCQ-09",
  "Coordinate Geometry": "MA-MCQ-10",
  "Three Dimensional Geometry": "MA-MCQ-11",
  "Vector Algebra": "MA-MCQ-12",
  "Statistics and Probability": "MA-MCQ-13",
  Trigonometry: "MA-MCQ-14",
};

export const BUILT_IN_CATALOG_CHAPTERS: CatalogChapterItem[] = [
  ...PHYSICS_TOPICS.map((chapter, idx) => ({
    id: `builtin_jee_main_physics_${idx + 1}`,
    course: "JEE Main",
    subject: "Physics",
    chapter,
    builtIn: true,
  })),
  ...MATHEMATICS_TOPICS.map((chapter, idx) => ({
    id: `builtin_jee_main_math_${idx + 1}`,
    course: "JEE Main",
    subject: "Mathematics",
    chapter,
    code: MATHEMATICS_TOPIC_CODES[chapter],
    defaultHardSetSize: 10,
    builtIn: true,
  })),
];

let dynamicCatalogCache: CatalogChapterItem[] = [];

export function setDynamicCatalogChapters(
  chapters: CatalogChapterItem[]
): void {
  dynamicCatalogCache = chapters;
}

export function getMergedCatalogChapters(
  customChapters?: CatalogChapterItem[]
): CatalogChapterItem[] {
  const extras = customChapters ?? dynamicCatalogCache;
  const seen = new Set<string>();
  const out: CatalogChapterItem[] = [];
  for (const item of [...BUILT_IN_CATALOG_CHAPTERS, ...extras]) {
    const key = `${item.course.trim().toLowerCase()}::${item.subject
      .trim()
      .toLowerCase()}::${item.chapter.trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function getCatalogCourses(
  customChapters?: CatalogChapterItem[]
): string[] {
  const merged = getMergedCatalogChapters(customChapters);
  const courses: string[] = [];
  for (const item of merged) {
    if (!courses.includes(item.course)) {
      courses.push(item.course);
    }
  }
  return courses;
}

export function getCatalogSubjectsForCourse(
  course: string,
  customChapters?: CatalogChapterItem[]
): string[] {
  const merged = getMergedCatalogChapters(customChapters);
  const subjects: string[] = [];
  for (const item of merged) {
    if (
      item.course.toLowerCase() === course.toLowerCase() &&
      !subjects.includes(item.subject)
    ) {
      subjects.push(item.subject);
    }
  }
  return subjects;
}

export function getCatalogChaptersFor(
  course: string,
  subject: string,
  customChapters?: CatalogChapterItem[]
): CatalogChapterItem[] {
  const merged = getMergedCatalogChapters(customChapters);
  return merged.filter(
    (item) =>
      item.course.toLowerCase() === course.toLowerCase() &&
      item.subject.toLowerCase() === subject.toLowerCase()
  );
}

export function findCatalogEntryByTopic(
  topic: string,
  customChapters?: CatalogChapterItem[],
  preferredCourse?: string,
  preferredSubject?: string
): CatalogChapterItem | undefined {
  const merged = getMergedCatalogChapters(customChapters);
  const lower = topic.trim().toLowerCase();
  if (!lower) return undefined;
  if (preferredCourse && preferredSubject) {
    const exactScoped = merged.find(
      (item) =>
        item.course.toLowerCase() === preferredCourse.toLowerCase() &&
        item.subject.toLowerCase() === preferredSubject.toLowerCase() &&
        item.chapter.toLowerCase() === lower
    );
    if (exactScoped) return exactScoped;
  }
  return merged.find((item) => item.chapter.toLowerCase() === lower);
}

export function getCourseForTopic(
  topic: string,
  customChapters?: CatalogChapterItem[]
): string {
  const entry = findCatalogEntryByTopic(topic, customChapters);
  return entry?.course || "JEE Main";
}

export function getSubjectForTopic(
  topic: string,
  customChapters?: CatalogChapterItem[]
): ApprovedSubject {
  const entry = findCatalogEntryByTopic(topic, customChapters);
  if (entry) return entry.subject;
  return (MATHEMATICS_TOPICS as readonly string[]).includes(topic)
    ? "Mathematics"
    : "Physics";
}

export function getTopicsForSubject(
  subject: ApprovedSubject,
  course = "JEE Main",
  customChapters?: CatalogChapterItem[]
): string[] {
  const items = getCatalogChaptersFor(course, subject, customChapters);
  if (items.length > 0) {
    return items.map((i) => i.chapter);
  }
  return subject === "Mathematics"
    ? [...MATHEMATICS_TOPICS]
    : [...PHYSICS_TOPICS];
}

export function isKnownCatalogTopic(
  topic: string,
  customChapters?: CatalogChapterItem[]
): boolean {
  return Boolean(findCatalogEntryByTopic(topic, customChapters));
}

export function getMathWorkOrderCode(
  topic: string,
  difficultyMode?: DifficultyMode,
  customChapters?: CatalogChapterItem[]
): string | null {
  const entry = findCatalogEntryByTopic(topic, customChapters);
  const base =
    entry?.code?.trim() ||
    (MATHEMATICS_TOPIC_CODES as Record<string, string>)[topic];
  if (!base) return null;
  if (!difficultyMode) return base;
  const suffix =
    difficultyMode === "Easy"
      ? "E"
      : difficultyMode === "Medium"
      ? "M"
      : difficultyMode === "Hard"
      ? "H"
      : "X";
  return `${base}${suffix}`;
}

export function getRecommendedSetSize(
  subject: ApprovedSubject,
  difficultyMode: DifficultyMode,
  fallback = 20,
  chapterEntry?: Pick<CatalogChapterItem, "defaultHardSetSize">
): number {
  if (difficultyMode === "Hard") {
    if (chapterEntry?.defaultHardSetSize) {
      return chapterEntry.defaultHardSetSize;
    }
    if (subject.toLowerCase() === "mathematics") {
      return 10;
    }
  }
  return fallback || 20;
}

export interface ParsedBulkChapter {
  chapter: string;
  code?: string;
}

export function parseBulkChapterLines(
  rawText: string,
  autoCodePrefix = "",
  existingCount = 0
): ParsedBulkChapter[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];
  const rawLines = trimmed.includes("\n")
    ? trimmed.split(/\r?\n/)
    : trimmed.split(/[,;]/);

  const prefixClean = autoCodePrefix.trim();
  const seen = new Set<string>();
  const results: ParsedBulkChapter[] = [];

  for (const rawLine of rawLines) {
    let line = rawLine.trim();
    if (!line) continue;
    // Strip leading bullets or numbering like "1. ", "01) ", "- ", "• "
    line = line.replace(/^(?:[-•*]+|\d{1,3}\s*[.):-])\s*/, "").trim();
    if (!line) continue;

    let code: string | undefined;
    // Match "[CH-MCQ-01] Atomic Structure" or "CH-MCQ-01: Atomic Structure" or "CH-MCQ-01 - Atomic Structure"
    const bracketMatch = line.match(/^\[([A-Za-z0-9_-]{2,24})\]\s*(.+)$/);
    const colonMatch = line.match(
      /^([A-Za-z]{1,6}-[A-Za-z0-9-]{2,20})\s*[:\-–—|]\s*(.+)$/
    );
    if (bracketMatch) {
      code = bracketMatch[1].trim().slice(0, 24);
      line = bracketMatch[2].trim();
    } else if (colonMatch) {
      code = colonMatch[1].trim().slice(0, 24);
      line = colonMatch[2].trim();
    }

    const chapter = line.replace(/\s+/g, " ").trim().slice(0, 100);
    if (chapter.length < 2) continue;
    const key = chapter.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    if (!code && prefixClean) {
      const seqNum = existingCount + results.length + 1;
      const needsDash = !/[-_]$/.test(prefixClean);
      code = `${prefixClean}${needsDash ? "-" : ""}${String(seqNum).padStart(
        2,
        "0"
      )}`.slice(0, 24);
    }

    results.push({ chapter, code });
  }

  return results;
}

export const EXCEL_HEADERS = [
  "Question_ID",
  "Course",
  "Subject",
  "Sub_Subject",
  "Topic",
  "Difficulty",
  "Language",
  "Question",
  "Option_A",
  "Option_B",
  "Option_C",
  "Option_D",
  "Correct_Ans",
  "Explanation",
  "Image_File",
  "OptA_Image_File",
  "OptB_Image_File",
  "OptC_Image_File",
  "OptD_Image_File",
  "Explanation_Image_File",
  "Also_Link_Courses",
] as const;

export interface QuestionRow {
  Question_ID: string;
  Course: string;
  Subject: string;
  Sub_Subject: string;
  Topic: string;
  Difficulty: DifficultyLevel;
  Language: "en" | "hi";
  Question: string;
  Option_A: string;
  Option_B: string;
  Option_C: string;
  Option_D: string;
  Correct_Ans: "A" | "B" | "C" | "D";
  Explanation: string;
  Image_File: string;
  OptA_Image_File: string;
  OptB_Image_File: string;
  OptC_Image_File: string;
  OptD_Image_File: string;
  Explanation_Image_File: string;
  Also_Link_Courses: string;
  sourceRef?: string;
  formulaNote?: string;
  auditWarning?: string;
}

export interface PresetBatch {
  id: string;
  title: string;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  description: string;
  questions: QuestionRow[];
  svgs: Record<string, string>;
}

export const ELECTRONIC_DEVICES_SVGS: Record<string, string> = {
  "Q001_A.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 210 120' width='210' height='120'><defs><linearGradient id='q1a-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><linearGradient id='q1a-d' x1='0' y1='0' x2='1' y2='1'><stop offset='0%' stop-color='#3b82f6'/><stop offset='100%' stop-color='#1d4ed8'/></linearGradient></defs><rect x='2' y='2' width='206' height='116' rx='8' fill='url(#q1a-bg)' stroke='#cbd5e1' stroke-width='1.2'/><path d='M 32 92 L 32 76 L 66 76 M 90 76 L 128 76 L 128 66 M 128 26 L 128 18 L 172 18' fill='none' stroke='#1e3a8a' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'/><path d='M 128 66 L 122 62 L 134 56 L 122 50 L 134 44 L 122 38 L 134 32 L 128 26' fill='none' stroke='#0f172a' stroke-width='2' stroke-linejoin='round'/><polygon points='66,64 66,88 90,76' fill='url(#q1a-d)' stroke='#1e3a8a' stroke-width='1.5'/><line x1='90' y1='64' x2='90' y2='88' stroke='#1e3a8a' stroke-width='3' stroke-linecap='round'/><g stroke='#1e3a8a' stroke-width='2.2' stroke-linecap='round'><line x1='20' y1='92' x2='44' y2='92'/><line x1='24' y1='97' x2='40' y2='97'/><line x1='28' y1='102' x2='36' y2='102'/></g><circle cx='172' cy='18' r='4' fill='#dc2626' stroke='#ffffff' stroke-width='1.2'/><text x='172' y='37' font-family='Segoe UI,Arial,sans-serif' font-size='13' font-weight='700' fill='#0f172a' text-anchor='middle'>−5 V</text></svg>`,

  "Q001_B.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 210 120' width='210' height='120'><defs><linearGradient id='q1b-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><linearGradient id='q1b-d' x1='1' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#3b82f6'/><stop offset='100%' stop-color='#1d4ed8'/></linearGradient></defs><rect x='2' y='2' width='206' height='116' rx='8' fill='url(#q1b-bg)' stroke='#cbd5e1' stroke-width='1.2'/><path d='M 28 84 L 56 84 M 80 84 L 102 84 M 142 84 L 176 84 L 176 26' fill='none' stroke='#1e3a8a' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'/><path d='M 102 84 L 106 78 L 112 90 L 118 78 L 124 90 L 130 78 L 136 90 L 142 84' fill='none' stroke='#0f172a' stroke-width='2' stroke-linejoin='round'/><polygon points='80,72 80,96 56,84' fill='url(#q1b-d)' stroke='#1e3a8a' stroke-width='1.5'/><line x1='56' y1='72' x2='56' y2='96' stroke='#1e3a8a' stroke-width='3' stroke-linecap='round'/><circle cx='28' cy='84' r='4' fill='#dc2626' stroke='#ffffff' stroke-width='1.2'/><circle cx='176' cy='26' r='4' fill='#dc2626' stroke='#ffffff' stroke-width='1.2'/><text x='28' y='68' font-family='Segoe UI,Arial,sans-serif' font-size='13' font-weight='700' fill='#0f172a' text-anchor='middle'>5 V</text><text x='164' y='30' font-family='Segoe UI,Arial,sans-serif' font-size='13' font-weight='700' fill='#0f172a' text-anchor='end'>10 V</text></svg>`,

  "Q001_C.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 210 120' width='210' height='120'><defs><linearGradient id='q1c-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><linearGradient id='q1c-d' x1='0' y1='0' x2='1' y2='1'><stop offset='0%' stop-color='#3b82f6'/><stop offset='100%' stop-color='#1d4ed8'/></linearGradient></defs><rect x='2' y='2' width='206' height='116' rx='8' fill='url(#q1c-bg)' stroke='#cbd5e1' stroke-width='1.2'/><path d='M 28 44 L 52 44 M 92 44 L 116 44 M 140 44 L 174 44 L 174 88' fill='none' stroke='#1e3a8a' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'/><path d='M 52 44 L 56 38 L 62 50 L 68 38 L 74 50 L 80 38 L 86 50 L 92 44' fill='none' stroke='#0f172a' stroke-width='2' stroke-linejoin='round'/><polygon points='116,32 116,56 140,44' fill='url(#q1c-d)' stroke='#1e3a8a' stroke-width='1.5'/><line x1='140' y1='32' x2='140' y2='56' stroke='#1e3a8a' stroke-width='3' stroke-linecap='round'/><g stroke='#1e3a8a' stroke-width='2.2' stroke-linecap='round'><line x1='162' y1='88' x2='186' y2='88'/><line x1='166' y1='93' x2='182' y2='93'/><line x1='170' y1='98' x2='178' y2='98'/></g><circle cx='28' cy='44' r='4' fill='#dc2626' stroke='#ffffff' stroke-width='1.2'/><text x='36' y='28' font-family='Segoe UI,Arial,sans-serif' font-size='13' font-weight='700' fill='#0f172a' text-anchor='middle'>−10 V</text></svg>`,

  "Q001_D.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 210 120' width='210' height='120'><defs><linearGradient id='q1d-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><linearGradient id='q1d-d' x1='1' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#3b82f6'/><stop offset='100%' stop-color='#1d4ed8'/></linearGradient></defs><rect x='2' y='2' width='206' height='116' rx='8' fill='url(#q1d-bg)' stroke='#cbd5e1' stroke-width='1.2'/><path d='M 34 30 L 80 30 M 104 30 L 160 30 L 160 48 M 160 88 L 160 102' fill='none' stroke='#1e3a8a' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'/><path d='M 160 48 L 154 52 L 166 58 L 154 64 L 166 70 L 154 76 L 166 82 L 160 88' fill='none' stroke='#0f172a' stroke-width='2' stroke-linejoin='round'/><polygon points='104,18 104,42 80,30' fill='url(#q1d-d)' stroke='#1e3a8a' stroke-width='1.5'/><line x1='80' y1='18' x2='80' y2='42' stroke='#1e3a8a' stroke-width='3' stroke-linecap='round'/><circle cx='34' cy='30' r='4' fill='#dc2626' stroke='#ffffff' stroke-width='1.2'/><circle cx='160' cy='102' r='4' fill='#dc2626' stroke='#ffffff' stroke-width='1.2'/><text x='38' y='50' font-family='Segoe UI,Arial,sans-serif' font-size='13' font-weight='700' fill='#0f172a' text-anchor='middle'>−12 V</text><text x='146' y='106' font-family='Segoe UI,Arial,sans-serif' font-size='13' font-weight='700' fill='#0f172a' text-anchor='end'>−5 V</text></svg>`,

  "Q002.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 380 220' width='380' height='220'><defs><linearGradient id='q2-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><linearGradient id='q2-d' x1='0' y1='0' x2='1' y2='1'><stop offset='0%' stop-color='#3b82f6'/><stop offset='100%' stop-color='#1d4ed8'/></linearGradient></defs><rect x='4' y='4' width='372' height='212' rx='10' fill='url(#q2-bg)' stroke='#cbd5e1' stroke-width='1.4'/><path d='M 76 100 L 76 26 L 190 26 L 190 42 M 190 86 L 190 124 M 190 168 L 190 194 L 76 194 L 76 112 M 190 106 L 238 106 M 264 106 L 306 106 L 306 124 M 306 168 L 306 194 L 190 194' fill='none' stroke='#1e3a8a' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'/><line x1='58' y1='100' x2='94' y2='100' stroke='#0f172a' stroke-width='2.4' stroke-linecap='round'/><line x1='67' y1='112' x2='85' y2='112' stroke='#0f172a' stroke-width='4.2' stroke-linecap='round'/><path d='M 190 42 L 183 46 L 197 53 L 183 60 L 197 67 L 183 74 L 197 81 L 190 86' fill='none' stroke='#0f172a' stroke-width='2' stroke-linejoin='round'/><path d='M 190 124 L 183 128 L 197 135 L 183 142 L 197 149 L 183 156 L 197 163 L 190 168' fill='none' stroke='#0f172a' stroke-width='2' stroke-linejoin='round'/><path d='M 306 124 L 299 128 L 313 135 L 299 142 L 313 149 L 299 156 L 313 163 L 306 168' fill='none' stroke='#0f172a' stroke-width='2' stroke-linejoin='round'/><polygon points='238,94 238,118 264,106' fill='url(#q2-d)' stroke='#1e3a8a' stroke-width='1.6'/><line x1='264' y1='94' x2='264' y2='118' stroke='#1e3a8a' stroke-width='3' stroke-linecap='round'/><circle cx='190' cy='106' r='3.8' fill='#dc2626' stroke='#ffffff' stroke-width='1.2'/><circle cx='190' cy='194' r='3.8' fill='#dc2626' stroke='#ffffff' stroke-width='1.2'/><text x='50' y='110' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='700' fill='#0f172a' text-anchor='end'>30 V</text><text x='54' y='94' font-family='Segoe UI,Arial,sans-serif' font-size='12' font-weight='700' fill='#dc2626'>+</text><text x='206' y='69' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='600' fill='#0f172a'>10 Ω</text><text x='206' y='151' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='600' fill='#0f172a'>10 Ω</text><text x='322' y='151' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='600' fill='#0f172a'>10 Ω</text><text x='176' y='111' font-family='Georgia,serif' font-size='15' font-weight='700' fill='#0f172a' text-anchor='end'>A</text><text x='176' y='189' font-family='Georgia,serif' font-size='15' font-weight='700' fill='#0f172a' text-anchor='end'>B</text></svg>`,

  "Q003.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 320 96' width='320' height='96'><defs><linearGradient id='q3-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><linearGradient id='q3-d' x1='0' y1='0' x2='1' y2='1'><stop offset='0%' stop-color='#3b82f6'/><stop offset='100%' stop-color='#1d4ed8'/></linearGradient></defs><rect x='3' y='3' width='314' height='90' rx='10' fill='url(#q3-bg)' stroke='#cbd5e1' stroke-width='1.4'/><path d='M 38 56 L 90 56 M 118 56 L 162 56 M 218 56 L 278 56' fill='none' stroke='#1e3a8a' stroke-width='2.4' stroke-linecap='round'/><path d='M 162 56 L 167 48 L 176 64 L 185 48 L 194 64 L 203 48 L 212 64 L 218 56' fill='none' stroke='#0f172a' stroke-width='2.2' stroke-linejoin='round'/><polygon points='90,42 90,70 118,56' fill='url(#q3-d)' stroke='#1e3a8a' stroke-width='1.6'/><line x1='118' y1='42' x2='118' y2='70' stroke='#1e3a8a' stroke-width='3.2' stroke-linecap='round'/><circle cx='38' cy='56' r='4.2' fill='#dc2626' stroke='#ffffff' stroke-width='1.2'/><circle cx='278' cy='56' r='4.2' fill='#dc2626' stroke='#ffffff' stroke-width='1.2'/><text x='38' y='36' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='700' fill='#0f172a' text-anchor='middle'>3 V</text><text x='190' y='35' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='600' fill='#0f172a' text-anchor='middle'>100 Ω</text><text x='278' y='36' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='700' fill='#0f172a' text-anchor='middle'>1 V</text></svg>`,

  "Q005.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 380 210' width='380' height='210'><defs><linearGradient id='q5-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><linearGradient id='q5-d1' x1='1' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#3b82f6'/><stop offset='100%' stop-color='#1d4ed8'/></linearGradient><linearGradient id='q5-d2' x1='0' y1='0' x2='1' y2='1'><stop offset='0%' stop-color='#3b82f6'/><stop offset='100%' stop-color='#1d4ed8'/></linearGradient></defs><rect x='4' y='4' width='372' height='202' rx='10' fill='url(#q5-bg)' stroke='#cbd5e1' stroke-width='1.4'/><path d='M 68 170 L 68 36 L 114 36 M 168 36 L 222 36 M 248 36 L 316 36 L 316 170 L 248 170 M 236 170 L 168 170 M 114 170 L 68 170 M 68 102 L 136 102 M 162 102 L 210 102 M 264 102 L 316 102' fill='none' stroke='#1e3a8a' stroke-width='2.2' stroke-linecap='round' stroke-linejoin='round'/><path d='M 114 36 L 119 29 L 128 43 L 137 29 L 146 43 L 155 29 L 163 43 L 168 36' fill='none' stroke='#0f172a' stroke-width='2' stroke-linejoin='round'/><path d='M 210 102 L 215 95 L 224 109 L 233 95 L 242 109 L 251 95 L 259 109 L 264 102' fill='none' stroke='#0f172a' stroke-width='2' stroke-linejoin='round'/><path d='M 114 170 L 119 163 L 128 177 L 137 163 L 146 177 L 155 163 L 163 177 L 168 170' fill='none' stroke='#0f172a' stroke-width='2' stroke-linejoin='round'/><polygon points='248,24 248,48 222,36' fill='url(#q5-d1)' stroke='#1e3a8a' stroke-width='1.6'/><line x1='222' y1='24' x2='222' y2='48' stroke='#1e3a8a' stroke-width='3' stroke-linecap='round'/><polygon points='136,90 136,114 162,102' fill='url(#q5-d2)' stroke='#1e3a8a' stroke-width='1.6'/><line x1='162' y1='90' x2='162' y2='114' stroke='#1e3a8a' stroke-width='3' stroke-linecap='round'/><line x1='236' y1='152' x2='236' y2='188' stroke='#0f172a' stroke-width='2.4' stroke-linecap='round'/><line x1='248' y1='161' x2='248' y2='179' stroke='#0f172a' stroke-width='4.2' stroke-linecap='round'/><polygon points='63,137 68,125 73,137' fill='#dc2626'/><circle cx='68' cy='102' r='3.2' fill='#1e3a8a'/><circle cx='316' cy='102' r='3.2' fill='#1e3a8a'/><text x='141' y='61' font-family='Segoe UI,Arial,sans-serif' font-size='13' font-weight='600' fill='#0f172a' text-anchor='middle'>20 Ω</text><text x='237' y='86' font-family='Segoe UI,Arial,sans-serif' font-size='13' font-weight='600' fill='#0f172a' text-anchor='middle'>30 Ω</text><text x='141' y='154' font-family='Segoe UI,Arial,sans-serif' font-size='13' font-weight='600' fill='#0f172a' text-anchor='middle'>20 Ω</text><text x='258' y='156' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='700' fill='#0f172a'>5 V</text><text x='227' y='156' font-family='Segoe UI,Arial,sans-serif' font-size='12' font-weight='700' fill='#dc2626' text-anchor='end'>+</text><text x='80' y='140' font-family='Georgia,serif' font-size='15' font-weight='700' fill='#dc2626'>I</text></svg>`,
};

export const EXPERIMENTAL_SKILLS_SVGS: Record<string, string> = {
  "Q001.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 520 180' width='520' height='180'><defs><linearGradient id='es1-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><linearGradient id='es1-metal' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#e2e8f0'/><stop offset='50%' stop-color='#f8fafc'/><stop offset='100%' stop-color='#cbd5e1'/></linearGradient></defs><rect x='4' y='4' width='512' height='172' rx='10' fill='url(#es1-bg)' stroke='#cbd5e1' stroke-width='1.4'/><rect x='28' y='24' width='464' height='58' rx='4' fill='url(#es1-metal)' stroke='#475569' stroke-width='1.5'/><text x='42' y='44' font-family='Segoe UI,Arial,sans-serif' font-size='12' font-weight='700' fill='#1e293b'>Main Scale (cm)</text><g stroke='#0f172a' stroke-width='1.6'><line x1='60' y1='82' x2='60' y2='54'/><line x1='96' y1='82' x2='96' y2='66'/><line x1='132' y1='82' x2='132' y2='66'/><line x1='168' y1='82' x2='168' y2='66'/><line x1='204' y1='82' x2='204' y2='66'/><line x1='240' y1='82' x2='240' y2='58'/><line x1='276' y1='82' x2='276' y2='66'/><line x1='312' y1='82' x2='312' y2='66'/><line x1='348' y1='82' x2='348' y2='66'/><line x1='384' y1='82' x2='384' y2='66'/><line x1='420' y1='82' x2='420' y2='54'/><line x1='456' y1='82' x2='456' y2='66'/></g><text x='60' y='49' font-family='JetBrains Mono,monospace' font-size='13' font-weight='700' fill='#0f172a' text-anchor='middle'>2.0</text><text x='240' y='52' font-family='JetBrains Mono,monospace' font-size='12' font-weight='600' fill='#334155' text-anchor='middle'>2.5</text><text x='420' y='49' font-family='JetBrains Mono,monospace' font-size='13' font-weight='700' fill='#0f172a' text-anchor='middle'>3.0</text><rect x='86' y='83' width='360' height='64' rx='4' fill='#eff6ff' stroke='#1d4ed8' stroke-width='1.5'/><text x='100' y='136' font-family='Segoe UI,Arial,sans-serif' font-size='12' font-weight='700' fill='#1e3a8a'>Vernier Scale (10 VSD = 9 MSD)</text><g stroke='#1e3a8a' stroke-width='1.6'><line x1='110' y1='83' x2='110' y2='106'/><line x1='142.4' y1='83' x2='142.4' y2='102'/><line x1='174.8' y1='83' x2='174.8' y2='102'/><line x1='207.2' y1='83' x2='207.2' y2='102'/><line x1='239.6' y1='83' x2='239.6' y2='106'/><line x1='272' y1='83' x2='272' y2='102'/><line x1='304.4' y1='83' x2='304.4' y2='102'/><line x1='336.8' y1='83' x2='336.8' y2='102'/><line x1='369.2' y1='83' x2='369.2' y2='102'/><line x1='401.6' y1='83' x2='401.6' y2='102'/><line x1='434' y1='83' x2='434' y2='106'/></g><circle cx='240' cy='82.5' r='5' fill='none' stroke='#dc2626' stroke-width='2'/><text x='110' y='119' font-family='JetBrains Mono,monospace' font-size='12' font-weight='700' fill='#1e3a8a' text-anchor='middle'>0</text><text x='240' y='119' font-family='JetBrains Mono,monospace' font-size='12' font-weight='700' fill='#dc2626' text-anchor='middle'>4</text><text x='434' y='119' font-family='JetBrains Mono,monospace' font-size='12' font-weight='700' fill='#1e3a8a' text-anchor='middle'>10</text></svg>`,
};

export const CURRENT_ELECTRICITY_SVGS: Record<string, string> = {
  "Q003.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 680 300' width='680' height='300'><defs><linearGradient id='q3-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><linearGradient id='q3-area' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#dc2626' stop-opacity='0.22'/><stop offset='100%' stop-color='#dc2626' stop-opacity='0.02'/></linearGradient><filter id='q3-sh' x='-10%' y='-10%' width='125%' height='125%'><feDropShadow dx='0' dy='2' stdDeviation='2' flood-color='#991b1b' flood-opacity='0.22'/></filter><marker id='q3-arr' viewBox='0 0 10 10' refX='8' refY='5' markerWidth='6' markerHeight='6' orient='auto-start-reverse'><path d='M 0 1.5 L 9 5 L 0 8.5 z' fill='#1e3a8a'/></marker></defs><rect x='4' y='4' width='672' height='292' rx='12' fill='url(#q3-bg)' stroke='#cbd5e1' stroke-width='1.5'/><g stroke='#e2e8f0' stroke-width='1'><line x1='85' y1='88' x2='295' y2='88'/><line x1='85' y1='128' x2='295' y2='128'/><line x1='85' y1='168' x2='295' y2='168'/><line x1='85' y1='208' x2='295' y2='208'/><line x1='135' y1='52' x2='135' y2='248'/><line x1='185' y1='52' x2='185' y2='248'/><line x1='235' y1='52' x2='235' y2='248'/><line x1='285' y1='52' x2='285' y2='248'/></g><path d='M 96 54 C 100 135 118 205 175 224 C 215 236 255 240 290 241 L 290 248 L 96 248 Z' fill='url(#q3-area)'/><path d='M 96 54 C 100 135 118 205 175 224 C 215 236 255 240 290 241' fill='none' stroke='#b91c1c' stroke-width='3' stroke-linecap='round' filter='url(#q3-sh)'/><line x1='85' y1='262' x2='85' y2='40' stroke='#1e3a8a' stroke-width='2.4' marker-end='url(#q3-arr)'/><line x1='70' y1='248' x2='308' y2='248' stroke='#1e3a8a' stroke-width='2.4' marker-end='url(#q3-arr)'/><circle cx='85' cy='248' r='3' fill='#1e3a8a'/><text x='48' y='150' transform='rotate(-90 48 150)' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='600' fill='#0f172a' text-anchor='middle'>Impedance →</text><text x='195' y='276' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='600' fill='#0f172a' text-anchor='middle'>Frequency →</text><text x='198' y='132' font-family='Georgia,serif' font-size='18' font-weight='700' fill='#0f172a'>X<tspan baseline-shift='sub' font-size='12'>1</tspan></text><g stroke='#e2e8f0' stroke-width='1'><line x1='405' y1='88' x2='615' y2='88'/><line x1='405' y1='128' x2='615' y2='128'/><line x1='405' y1='168' x2='615' y2='168'/><line x1='405' y1='208' x2='615' y2='208'/><line x1='455' y1='52' x2='455' y2='248'/><line x1='505' y1='52' x2='505' y2='248'/><line x1='555' y1='52' x2='555' y2='248'/><line x1='605' y1='52' x2='605' y2='248'/></g><path d='M 405 248 L 610 66 L 610 248 Z' fill='url(#q3-area)'/><line x1='405' y1='248' x2='610' y2='66' stroke='#b91c1c' stroke-width='3' stroke-linecap='round' filter='url(#q3-sh)'/><line x1='405' y1='262' x2='405' y2='40' stroke='#1e3a8a' stroke-width='2.4' marker-end='url(#q3-arr)'/><line x1='390' y1='248' x2='628' y2='248' stroke='#1e3a8a' stroke-width='2.4' marker-end='url(#q3-arr)'/><circle cx='405' cy='248' r='3.5' fill='#b91c1c' stroke='#ffffff' stroke-width='1'/><text x='368' y='150' transform='rotate(-90 368 150)' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='600' fill='#0f172a' text-anchor='middle'>Impedance →</text><text x='515' y='276' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='600' fill='#0f172a' text-anchor='middle'>Frequency →</text><text x='618' y='72' font-family='Georgia,serif' font-size='18' font-weight='700' fill='#0f172a'>X<tspan baseline-shift='sub' font-size='12'>2</tspan></text></svg>`,

  "Q008.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 460 300' width='460' height='300'><defs><linearGradient id='q8-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><linearGradient id='q8-area' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#dc2626' stop-opacity='0.24'/><stop offset='100%' stop-color='#dc2626' stop-opacity='0.02'/></linearGradient><filter id='q8-sh' x='-10%' y='-10%' width='125%' height='125%'><feDropShadow dx='0' dy='2' stdDeviation='2' flood-color='#991b1b' flood-opacity='0.24'/></filter><marker id='q8-arr' viewBox='0 0 10 10' refX='8' refY='5' markerWidth='6' markerHeight='6' orient='auto-start-reverse'><path d='M 0 1.5 L 9 5 L 0 8.5 z' fill='#1e3a8a'/></marker></defs><rect x='4' y='4' width='452' height='292' rx='12' fill='url(#q8-bg)' stroke='#cbd5e1' stroke-width='1.5'/><g stroke='#e2e8f0' stroke-width='1'><line x1='90' y1='85' x2='405' y2='85'/><line x1='90' y1='125' x2='405' y2='125'/><line x1='90' y1='165' x2='405' y2='165'/><line x1='90' y1='205' x2='405' y2='205'/><line x1='140' y1='48' x2='140' y2='245'/><line x1='190' y1='48' x2='190' y2='245'/><line x1='240' y1='48' x2='240' y2='245'/><line x1='290' y1='48' x2='290' y2='245'/><line x1='340' y1='48' x2='340' y2='245'/><line x1='390' y1='48' x2='390' y2='245'/></g><path d='M 90 245 C 145 232 182 165 208 105 C 221 75 228 68 235 68 C 242 68 249 75 262 105 C 288 165 325 222 385 234 L 385 245 L 90 245 Z' fill='url(#q8-area)'/><path d='M 90 245 C 145 232 182 165 208 105 C 221 75 228 68 235 68 C 242 68 249 75 262 105 C 288 165 325 222 385 234' fill='none' stroke='#b91c1c' stroke-width='3' stroke-linecap='round' filter='url(#q8-sh)'/><line x1='235' y1='44' x2='235' y2='245' stroke='#334155' stroke-width='1.8' stroke-dasharray='5,4'/><line x1='90' y1='245' x2='90' y2='36' stroke='#1e3a8a' stroke-width='2.4' marker-end='url(#q8-arr)'/><line x1='90' y1='245' x2='418' y2='245' stroke='#1e3a8a' stroke-width='2.4' marker-end='url(#q8-arr)'/><circle cx='235' cy='68' r='4.5' fill='#dc2626' stroke='#ffffff' stroke-width='1.8'/><circle cx='90' cy='245' r='3' fill='#1e3a8a'/><text x='50' y='145' transform='rotate(-90 50 145)' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='600' fill='#0f172a' text-anchor='middle'>(current) I</text><text x='246' y='57' font-family='Georgia,serif' font-size='16' font-weight='700' fill='#0f172a'>I<tspan baseline-shift='sub' font-size='11'>m</tspan></text><text x='235' y='268' font-family='Georgia,serif' font-size='16' font-weight='700' fill='#0f172a' text-anchor='middle'>f<tspan baseline-shift='sub' font-size='11'>r</tspan></text><text x='362' y='272' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='600' fill='#0f172a' text-anchor='middle'>(freq.)</text></svg>`,
};

export const KINEMATICS_PML001_020_SVGS: Record<string, string> = {
  "Q007.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 380 210' width='380' height='210'><defs><linearGradient id='kin7-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><marker id='kin7-arr' viewBox='0 0 10 10' refX='7' refY='5' markerWidth='5' markerHeight='5' orient='auto-start-reverse'><path d='M 0 1.5 L 9 5 L 0 8.5 z' fill='#1e3a8a'/></marker></defs><rect x='4' y='4' width='372' height='202' rx='10' fill='url(#kin7-bg)' stroke='#cbd5e1' stroke-width='1.4'/><path d='M 64 162 L 128 162 L 128 134 L 192 134 L 192 106 L 256 106 L 256 78 L 320 78 L 320 50' fill='none' stroke='#2563eb' stroke-width='2.6' stroke-linecap='round' stroke-linejoin='round'/><line x1='52' y1='162' x2='52' y2='134' stroke='#1e3a8a' stroke-width='1.6' marker-start='url(#kin7-arr)' marker-end='url(#kin7-arr)'/><text x='38' y='152' font-family='Segoe UI,Arial,sans-serif' font-size='13' font-weight='700' fill='#0f172a' text-anchor='middle'>5</text><line x1='64' y1='176' x2='128' y2='176' stroke='#1e3a8a' stroke-width='1.6' marker-start='url(#kin7-arr)' marker-end='url(#kin7-arr)'/><text x='96' y='193' font-family='Segoe UI,Arial,sans-serif' font-size='13' font-weight='700' fill='#0f172a' text-anchor='middle'>12</text><circle cx='64' cy='162' r='3.5' fill='#dc2626'/><circle cx='320' cy='50' r='3.5' fill='#16a34a'/><text x='74' y='150' font-family='Segoe UI,Arial,sans-serif' font-size='11.5' font-weight='600' fill='#475569'>Start (Ant)</text><text x='314' y='38' font-family='Segoe UI,Arial,sans-serif' font-size='11.5' font-weight='600' fill='#15803d' text-anchor='end'>4 Stairs (12 cm × 5 cm each)</text></svg>`,

  "Q008.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 360 240' width='360' height='240'><defs><linearGradient id='kin8-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><linearGradient id='kin8-cone' x1='0' y1='0' x2='1' y2='0'><stop offset='0%' stop-color='#dbeafe' stop-opacity='0.55'/><stop offset='50%' stop-color='#eff6ff' stop-opacity='0.2'/><stop offset='100%' stop-color='#bfdbfe' stop-opacity='0.6'/></linearGradient><marker id='kin8-arr' viewBox='0 0 10 10' refX='7' refY='5' markerWidth='5' markerHeight='5' orient='auto-start-reverse'><path d='M 0 1.5 L 9 5 L 0 8.5 z' fill='#1e3a8a'/></marker></defs><rect x='4' y='4' width='352' height='232' rx='10' fill='url(#kin8-bg)' stroke='#cbd5e1' stroke-width='1.4'/><polygon points='190,36 116,184 264,184' fill='url(#kin8-cone)'/><ellipse cx='190' cy='184' rx='74' ry='18' fill='#eff6ff' stroke='#2563eb' stroke-width='2'/><path d='M 116 184 L 190 36 L 264 184' fill='none' stroke='#2563eb' stroke-width='2.2' stroke-linejoin='round'/><line x1='190' y1='36' x2='190' y2='184' stroke='#1e3a8a' stroke-width='1.6' stroke-dasharray='5,4'/><line x1='190' y1='184' x2='264' y2='184' stroke='#1e3a8a' stroke-width='1.8'/><path d='M 190 202 C 235 196 248 166 154 148 C 142 145 144 128 218 112 C 228 108 215 86 172 74 C 166 70 182 50 190 36' fill='none' stroke='#1d4ed8' stroke-width='1.8' stroke-dasharray='4,3'/><line x1='94' y1='36' x2='94' y2='184' stroke='#1e3a8a' stroke-width='1.6' marker-start='url(#kin8-arr)' marker-end='url(#kin8-arr)'/><text x='66' y='114' font-family='Segoe UI,Arial,sans-serif' font-size='13' font-weight='700' fill='#0f172a' text-anchor='middle'>12 cm</text><circle cx='190' cy='36' r='3.8' fill='#dc2626'/><circle cx='190' cy='202' r='3.8' fill='#dc2626'/><text x='190' y='24' font-family='Georgia,serif' font-size='15' font-weight='700' fill='#0f172a' text-anchor='middle'>B</text><text x='190' y='222' font-family='Georgia,serif' font-size='15' font-weight='700' fill='#0f172a' text-anchor='middle'>A</text><text x='232' y='178' font-family='Segoe UI,Arial,sans-serif' font-size='12.5' font-weight='700' fill='#0f172a' text-anchor='middle'>5 cm</text></svg>`,

  "Q009.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 340 230' width='340' height='230'><defs><linearGradient id='kin9-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><marker id='kin9-arr' viewBox='0 0 10 10' refX='7' refY='5' markerWidth='5.5' markerHeight='5.5' orient='auto-start-reverse'><path d='M 0 1.5 L 9 5 L 0 8.5 z' fill='#1d4ed8'/></marker></defs><rect x='4' y='4' width='332' height='222' rx='10' fill='url(#kin9-bg)' stroke='#cbd5e1' stroke-width='1.4'/><circle cx='170' cy='115' r='68' fill='#f8fafc' stroke='#2563eb' stroke-width='2.3'/><line x1='102' y1='115' x2='170' y2='115' stroke='#1d4ed8' stroke-width='2.2'/><line x1='170' y1='115' x2='170' y2='183' stroke='#1d4ed8' stroke-width='2.2'/><rect x='158' y='115' width='12' height='12' fill='none' stroke='#64748b' stroke-width='1.3'/><path d='M 122 67 L 126 63' fill='none' stroke='#1d4ed8' stroke-width='2' marker-end='url(#kin9-arr)'/><path d='M 218 67 L 222 71' fill='none' stroke='#1d4ed8' stroke-width='2' marker-end='url(#kin9-arr)'/><path d='M 122 163 L 126 167' fill='none' stroke='#1d4ed8' stroke-width='2' marker-end='url(#kin9-arr)'/><line x1='130' y1='115' x2='142' y2='115' stroke='#1d4ed8' stroke-width='2' marker-end='url(#kin9-arr)'/><line x1='170' y1='140' x2='170' y2='154' stroke='#1d4ed8' stroke-width='2' marker-end='url(#kin9-arr)'/><circle cx='102' cy='115' r='4' fill='#dc2626'/><circle cx='170' cy='115' r='3.5' fill='#0f172a'/><circle cx='170' cy='183' r='4' fill='#dc2626'/><text x='86' y='120' font-family='Georgia,serif' font-size='15' font-weight='700' fill='#0f172a' text-anchor='end'>A</text><text x='180' y='110' font-family='Georgia,serif' font-size='15' font-weight='700' fill='#0f172a'>O</text><text x='170' y='204' font-family='Georgia,serif' font-size='15' font-weight='700' fill='#0f172a' text-anchor='middle'>B</text><text x='110' y='56' font-family='Segoe UI,Arial,sans-serif' font-size='13.5' font-weight='700' fill='#1d4ed8'>P</text><text x='136' y='106' font-family='Segoe UI,Arial,sans-serif' font-size='13.5' font-weight='700' fill='#1d4ed8'>Q</text><text x='108' y='175' font-family='Segoe UI,Arial,sans-serif' font-size='13.5' font-weight='700' fill='#1d4ed8'>R</text></svg>`,
};

export const TELEGRAM_AC_CIRCUITS_SVGS: Record<string, string> = {
  "Q004.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 380 220' width='380' height='220'><defs><linearGradient id='tg4-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><radialGradient id='tg4-bulb' cx='50%' cy='50%' r='55%'><stop offset='0%' stop-color='#fef08a'/><stop offset='65%' stop-color='#fde047' stop-opacity='0.35'/><stop offset='100%' stop-color='#ffffff' stop-opacity='0'/></radialGradient><linearGradient id='tg4-rod' x1='0' y1='0' x2='1' y2='0'><stop offset='0%' stop-color='#64748b'/><stop offset='50%' stop-color='#94a3b8'/><stop offset='100%' stop-color='#475569'/></linearGradient></defs><rect x='4' y='4' width='372' height='212' rx='10' fill='url(#tg4-bg)' stroke='#cbd5e1' stroke-width='1.4'/><rect x='110' y='34' width='86' height='9' rx='3' fill='url(#tg4-rod)' stroke='#334155' stroke-width='1'/><text x='153' y='26' font-family='Segoe UI,Arial,sans-serif' font-size='11.5' font-weight='600' fill='#334155' text-anchor='middle'>Iron rod core</text><path d='M 66 170 L 66 56 L 106 56' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round' stroke-linejoin='round'/><path d='M 106 56 C 106 40 120 40 120 56 C 120 63 114 63 114 56 C 114 40 132 40 132 56 C 132 63 126 63 126 56 C 126 40 144 40 144 56 C 144 63 138 63 138 56 C 138 40 156 40 156 56 C 156 63 150 63 150 56 C 150 40 168 40 168 56 C 168 63 162 63 162 56 C 162 40 180 40 180 56 C 180 63 174 63 174 56 C 174 40 192 40 192 56' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round' stroke-linejoin='round'/><path d='M 192 56 L 238 56' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round'/><circle cx='258' cy='56' r='24' fill='url(#tg4-bulb)'/><circle cx='258' cy='56' r='17' fill='#ffffff' stroke='#1d4ed8' stroke-width='2.2'/><path d='M 241 56 L 250 56 C 250 45 256 45 256 54 C 256 58 253 58 253 54 C 253 45 263 45 263 54 C 263 58 260 58 260 54 C 260 45 266 45 266 56 L 275 56' fill='none' stroke='#d97706' stroke-width='2' stroke-linecap='round'/><path d='M 275 56 L 314 56 L 314 170 L 236 170' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round' stroke-linejoin='round'/><line x1='212' y1='160' x2='236' y2='170' stroke='#1d4ed8' stroke-width='2.4' stroke-linecap='round'/><circle cx='236' cy='170' r='3' fill='#1d4ed8'/><circle cx='210' cy='170' r='3' fill='#1d4ed8'/><path d='M 210 170 L 166 170' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round'/><circle cx='148' cy='170' r='18' fill='#ffffff' stroke='#1d4ed8' stroke-width='2.2'/><path d='M 137 170 Q 142.5 160 148 170 T 159 170' fill='none' stroke='#1d4ed8' stroke-width='2.2' stroke-linecap='round'/><path d='M 130 170 L 66 170' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round'/><text x='149' y='80' font-family='Segoe UI,Arial,sans-serif' font-size='12.5' font-weight='700' fill='#0f172a' text-anchor='middle'>Inductor (L)</text><text x='258' y='92' font-family='Segoe UI,Arial,sans-serif' font-size='12.5' font-weight='700' fill='#0f172a' text-anchor='middle'>Light Bulb</text><text x='148' y='203' font-family='Segoe UI,Arial,sans-serif' font-size='12.5' font-weight='700' fill='#0f172a' text-anchor='middle'>AC Source</text><text x='224' y='192' font-family='Segoe UI,Arial,sans-serif' font-size='12' font-weight='600' fill='#334155' text-anchor='middle'>Key (K)</text></svg>`,

  "Q005.svg": `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 420 230' width='420' height='230'><defs><linearGradient id='tg5-bg' x1='0' y1='0' x2='0' y2='1'><stop offset='0%' stop-color='#ffffff'/><stop offset='100%' stop-color='#f8fafc'/></linearGradient><marker id='tg5-arr' viewBox='0 0 10 10' refX='7' refY='5' markerWidth='5.5' markerHeight='5.5' orient='auto-start-reverse'><path d='M 0 1.5 L 9 5 L 0 8.5 z' fill='#1d4ed8'/></marker></defs><rect x='4' y='4' width='412' height='222' rx='10' fill='url(#tg5-bg)' stroke='#cbd5e1' stroke-width='1.4'/><path d='M 56 176 L 56 48 L 88 48' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round' stroke-linejoin='round'/><path d='M 88 48 C 88 34 100 34 100 48 C 100 54 95 54 95 48 C 95 34 110 34 110 48 C 110 54 105 54 105 48 C 105 34 120 34 120 48 C 120 54 115 54 115 48 C 115 34 130 34 130 48 C 130 54 125 54 125 48 C 125 34 140 34 140 48' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round'/><path d='M 140 48 L 198 48' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round'/><line x1='198' y1='32' x2='198' y2='64' stroke='#1d4ed8' stroke-width='2.6' stroke-linecap='round'/><line x1='210' y1='32' x2='210' y2='64' stroke='#1d4ed8' stroke-width='2.6' stroke-linecap='round'/><path d='M 210 48 L 268 48' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round'/><path d='M 268 48 L 273 39 L 282 57 L 291 39 L 300 57 L 309 39 L 318 57 L 323 48' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linejoin='round'/><path d='M 323 48 L 364 48 L 364 176 L 230 176' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round' stroke-linejoin='round'/><circle cx='210' cy='176' r='20' fill='#ffffff' stroke='#1d4ed8' stroke-width='2.3'/><path d='M 198 176 Q 204 165 210 176 T 222 176' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round'/><path d='M 190 176 L 56 176' fill='none' stroke='#1d4ed8' stroke-width='2.3' stroke-linecap='round'/><text x='114' y='26' font-family='Georgia,serif' font-size='14' font-weight='700' fill='#0f172a' text-anchor='middle'>L</text><text x='204' y='26' font-family='Georgia,serif' font-size='14' font-weight='700' fill='#0f172a' text-anchor='middle'>C</text><text x='296' y='26' font-family='Georgia,serif' font-size='14' font-weight='700' fill='#0f172a' text-anchor='middle'>R</text><line x1='96' y1='106' x2='70' y2='106' stroke='#1d4ed8' stroke-width='1.8' marker-end='url(#tg5-arr)'/><line x1='132' y1='106' x2='158' y2='106' stroke='#1d4ed8' stroke-width='1.8' marker-end='url(#tg5-arr)'/><text x='114' y='111' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='700' fill='#0f172a' text-anchor='middle'>40V</text><line x1='186' y1='106' x2='166' y2='106' stroke='#1d4ed8' stroke-width='1.8' marker-end='url(#tg5-arr)'/><line x1='222' y1='106' x2='244' y2='106' stroke='#1d4ed8' stroke-width='1.8' marker-end='url(#tg5-arr)'/><text x='204' y='111' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='700' fill='#0f172a' text-anchor='middle'>10V</text><line x1='278' y1='106' x2='252' y2='106' stroke='#1d4ed8' stroke-width='1.8' marker-end='url(#tg5-arr)'/><line x1='314' y1='106' x2='346' y2='106' stroke='#1d4ed8' stroke-width='1.8' marker-end='url(#tg5-arr)'/><text x='296' y='111' font-family='Segoe UI,Arial,sans-serif' font-size='14' font-weight='700' fill='#0f172a' text-anchor='middle'>40V</text><text x='210' y='212' font-family='Georgia,serif' font-size='15' font-weight='700' fill='#0f172a' text-anchor='middle'>V</text></svg>`,
};

export const PRESET_BATCHES: PresetBatch[] = [
  {
    id: "kinematics-telegram-pml001-020",
    title: "Telegram Bot Batch — Kinematics: Distance, Displacement & Velocity (PML001–PML020)",
    topic: "Kinematics",
    difficultyMode: "Easy",
    description:
      "20 verified Kinematics MCQs (Exercise-I Conceptual Questions PML001–PML020) from your Telegram upload, complete with standalone SVGs Q007.svg (4 Stairs), Q008.svg (Conical Birthday Hat), and Q009.svg (Circular Paths P, Q, R).",
    svgs: KINEMATICS_PML001_020_SVGS,
    questions: [
      {
        Question_ID: "Q001",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "If displacement of a particle is zero, the distance covered:",
        Option_A: "must be zero",
        Option_B: "may or may not be zero",
        Option_C: "cannot be zero",
        Option_D: "depends upon the particle",
        Correct_Ans: "B",
        Explanation:
          "If a particle remains at rest, both displacement and distance are zero. If a particle travels along a closed path and returns to its starting point, its net displacement is zero while distance covered is positive. Hence distance covered may or may not be zero.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML001 (Q1)",
        formulaNote: "Δr = 0 ⇒ distance ≥ 0 (zero if at rest, > 0 for closed loop)",
      },
      {
        Question_ID: "Q002",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "If the distance covered is zero, the displacement:",
        Option_A: "must be zero",
        Option_B: "may or may not be zero",
        Option_C: "cannot be zero",
        Option_D: "depends upon the particle",
        Correct_Ans: "A",
        Explanation:
          "Magnitude of displacement is always less than or equal to the distance covered (|displacement| ≤ distance). Therefore, if distance covered is zero, the particle has not moved at all and its displacement must be zero.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML002 (Q2)",
        formulaNote: "0 ≤ |Δr| ≤ distance ⇒ if distance = 0, Δr = 0",
      },
      {
        Question_ID: "Q003",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "The location of a particle is changed. What can we say about the displacement and distance covered by the particle:",
        Option_A: "Both cannot be zero",
        Option_B: "One of the two may be zero",
        Option_C: "Both must be zero",
        Option_D: "If one is positive, the other is negative and vice-versa",
        Correct_Ans: "A",
        Explanation:
          "Since the location (position) of the particle has changed, its initial and final positions are distinct (r_f ≠ r_i). Thus the displacement Δr = r_f − r_i ≠ 0, and the path length (distance) ≥ |Δr| > 0. Therefore, both cannot be zero.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML003 (Q3)",
        formulaNote: "r_f ≠ r_i ⇒ |Δr| > 0 and distance ≥ |Δr| > 0",
      },
      {
        Question_ID: "Q004",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "The numerical ratio of distance to the displacement covered is always:",
        Option_A: "less than one",
        Option_B: "equal to one",
        Option_C: "equal to or less than one",
        Option_D: "equal to or greater than one",
        Correct_Ans: "D",
        Explanation:
          "Because the shortest path between two points is a straight line, total path length (distance) is always greater than or equal to the magnitude of displacement. Hence distance / |displacement| ≥ 1.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML004 (Q4)",
        formulaNote: "Distance / |Displacement| ≥ 1",
      },
      {
        Question_ID: "Q005",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "Milkha Singh can cover one round of a circular park in 40 second. After 1 minute and 40 second, he will cover a distance and displacement respectively (R = Radius of circle):",
        Option_A: "Zero, Zero",
        Option_B: "4πR, R",
        Option_C: "5πR, 2R",
        Option_D: "6πR, 2R",
        Correct_Ans: "C",
        Explanation:
          "Total time t = 1 min 40 s = 100 s. Time period per round T = 40 s, so number of rounds n = 100 / 40 = 2.5 rounds. Distance covered = 2.5 × (2πR) = 5πR. After 2.5 rounds, he is diametrically opposite to his starting point, so magnitude of displacement = 2R.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML005 (Q5)",
        formulaNote: "n = 100/40 = 2.5 rounds ⇒ s = 2.5(2πR) = 5πR, |Δr| = 2R",
      },
      {
        Question_ID: "Q006",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A hall has the dimensions 10 m × 10 m × 10 m. A fly starting at one corner ends up at a diagonally opposite corner. The magnitude of its displacement is nearly:",
        Option_A: "5√3 m",
        Option_B: "10√3 m",
        Option_C: "20√3 m",
        Option_D: "30√3 m",
        Correct_Ans: "B",
        Explanation:
          "The displacement between two diagonally opposite corners of a cube of side a = 10 m is the body diagonal: |Δr| = √(10² + 10² + 10²) = 10√3 m.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML006 (Q6)",
        formulaNote: "|Δr| = √(L² + B² + H²) = √(10² + 10² + 10²) = 10√3 m",
      },
      {
        Question_ID: "Q007",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "An ant is scramping on the stairs as shown in the figure. There are '4' stairs and each stair has width of 12 cm and height of 5 cm. The distance travelled by the ant to scramp the stairs is:",
        Option_A: "52 cm",
        Option_B: "68 cm",
        Option_C: "48 cm",
        Option_D: "20 cm",
        Correct_Ans: "B",
        Explanation:
          "Along each stair, the ant travels a horizontal width of 12 cm and a vertical height of 5 cm, so path length per stair = 12 + 5 = 17 cm. For 4 stairs, total distance travelled = 4 × (12 + 5) = 4 × 17 = 68 cm.",
        Image_File: "Q007.svg",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML007 (Q7)",
        formulaNote: "Distance = 4 × (width + height) = 4 × (12 + 5) = 68 cm",
      },
      {
        Question_ID: "Q008",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "An insect starts climbing a conical birthday hat of radius 5 cm at base. It starts from point A and reaches point B, taking spiral path on the hat. Find out its displacement if height is 12 cm:",
        Option_A: "12 cm",
        Option_B: "8 cm",
        Option_C: "13 cm",
        Option_D: "25 cm",
        Correct_Ans: "C",
        Explanation:
          "Displacement depends only on the straight-line distance between starting point A on the circular base rim (radius R = 5 cm) and apex B (height H = 12 cm). By Pythagoras' theorem, |AB| = √(R² + H²) = √(5² + 12²) = √169 = 13 cm.",
        Image_File: "Q008.svg",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML008 (Q8)",
        formulaNote: "|Δr| = √(R² + H²) = √(5² + 12²) = 13 cm",
      },
      {
        Question_ID: "Q009",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "Three particles P, Q and R are situated at point A on the circular path of radius 10 m. All three particles move along different paths and reach point B as shown in figure. Then the ratio of distance traversed by particles P and R is:",
        Option_A: "3/4",
        Option_B: "3/1",
        Option_C: "3π/4",
        Option_D: "π/3",
        Correct_Ans: "B",
        Explanation:
          "Points A and B subtend a right angle (90°) at the centre O. Particle P moves clockwise along the major arc of length (3/4)(2πR) = 3πR/2, while particle R moves anticlockwise along the minor quarter-circle arc of length (1/4)(2πR) = πR/2. Thus ratio of distances s_P / s_R = (3πR/2) / (πR/2) = 3/1.",
        Image_File: "Q009.svg",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML009 (Q9)",
        formulaNote: "s_P = (3/4)(2πR), s_R = (1/4)(2πR) ⇒ s_P / s_R = 3/1",
      },
      {
        Question_ID: "Q010",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A body moves along the curved path of a semi circle. Calculate the ratio of distance to displacement:",
        Option_A: "11 : 7",
        Option_B: "7 : 11",
        Option_C: "11 : √2 × 7",
        Option_D: "7 : 11√2",
        Correct_Ans: "A",
        Explanation:
          "For a semicircle of radius R, distance covered s = πR and magnitude of displacement |Δr| = 2R. Ratio = πR / (2R) = π / 2 = (22/7) / 2 = 11 / 7 = 11 : 7.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML010 (Q10)",
        formulaNote: "s / |Δr| = πR / (2R) = (22/7)/2 = 11 : 7",
      },
      {
        Question_ID: "Q011",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "Distance travelled by the tip of minute hand of length 10 cm in 100 sec is:",
        Option_A: "π / 180 m",
        Option_B: "π / 360 m",
        Option_C: "π / 1200 m",
        Option_D: "3π / 2160 m",
        Correct_Ans: "A",
        Explanation:
          "A minute hand completes one full revolution (2π rad) in 3600 s. In t = 100 s, angle swept θ = 2π × (100 / 3600) = π / 18 rad. Given radius R = 10 cm = 0.1 m, arc distance s = Rθ = 0.1 × (π / 18) = π / 180 m.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML011 (Q11)",
        formulaNote: "s = R · ωt = (0.1 m) × (2π / 3600) × 100 = π/180 m",
      },
      {
        Question_ID: "Q012",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "If a particle moves from point P(2, 3, 5) to point Q(3, 4, 5). Its displacement vector be:",
        Option_A: "î + ĵ + 10k̂",
        Option_B: "î + ĵ + 5k̂",
        Option_C: "î + ĵ",
        Option_D: "2î + 4ĵ + 6k̂",
        Correct_Ans: "C",
        Explanation:
          "Displacement vector Δr = r_Q − r_P = (3 − 2)î + (4 − 3)ĵ + (5 − 5)k̂ = î + ĵ.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML012 (Q12)",
        formulaNote: "Δr = (3−2)î + (4−3)ĵ + (5−5)k̂ = î + ĵ",
      },
      {
        Question_ID: "Q013",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A man walks 30 m towards north, then 20 m towards east and the last 30√2 m towards south-east. The displacement from origin is:",
        Option_A: "10 m towards west",
        Option_B: "50 m towards east",
        Option_C: "60√2 m towards north west",
        Option_D: "60√2 m towards east north",
        Correct_Ans: "B",
        Explanation:
          "Taking East as +î and North as +ĵ: d₁ = 30ĵ, d₂ = 20î, and d₃ = 30√2(cos 45° î − sin 45° ĵ) = 30î − 30ĵ. Net displacement Δr = d₁ + d₂ + d₃ = (20 + 30)î + (30 − 30)ĵ = 50î, i.e., 50 m towards east.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML013 (Q13)",
        formulaNote: "Δr = 30ĵ + 20î + (30î − 30ĵ) = 50î (50 m East)",
      },
      {
        Question_ID: "Q014",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A person walks 80 m east, then turns right through angle 143° walks further 50 m and stops. His position relative to the starting point is:",
        Option_A: "50 m, 53° east of south",
        Option_B: "50 m, 53° south of east",
        Option_C: "30 m, 37° south of east",
        Option_D: "30 m, 53° south of east",
        Correct_Ans: "A",
        Explanation:
          "Initially walking East (+î), turning right by 143° gives a heading 53° West of South (or 37° South of West): d₂ = 50(−cos 37° î − sin 37° ĵ) = −40î − 30ĵ. Total displacement Δr = 80î + (−40î − 30ĵ) = 40î − 30ĵ. Magnitude |Δr| = √(40² + (−30)²) = 50 m, and angle east of south is tan⁻¹(40/30) = 53° east of south.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML014 (Q14)",
        formulaNote: "Δr = 80î + (-40î - 30ĵ) = 40î - 30ĵ ⇒ 50 m, 53° east of south",
      },
      {
        Question_ID: "Q015",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A drunkard is walking along a straight road. He takes 5 steps forward and 3 steps backward, followed by 5 steps forward and 3 steps backward and so on. Each step is one meter long and takes one second. There is a pit on the road 13 meters away from the starting point. The drunkard will fall into the pit after:",
        Option_A: "29 s",
        Option_B: "21 s",
        Option_C: "37 s",
        Option_D: "31 s",
        Correct_Ans: "C",
        Explanation:
          "In each cycle of 5 + 3 = 8 steps (8 seconds), net forward displacement is 5 − 3 = 2 m. Before the final 5-step forward run into the pit at 13 m, he reaches 13 − 5 = 8 m in 8 / 2 = 4 complete cycles (4 × 8 = 32 s) without touching 13 m earlier. On the 5th cycle, taking 5 steps forward (5 s) from 8 m brings him to 8 + 5 = 13 m (the pit) at t = 32 + 5 = 37 s.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML015 (Q15)",
        formulaNote: "4 cycles × 2 m = 8 m in 32 s; +5 steps forward (5 s) = 13 m in 37 s",
      },
      {
        Question_ID: "Q016",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A train covers the first half of the distance between two stations with a speed of 30 km/h and the other half with 70 km/h. Then its average speed is:",
        Option_A: "50 km/h",
        Option_B: "48 km/h",
        Option_C: "42 km/h",
        Option_D: "100 km/h",
        Correct_Ans: "C",
        Explanation:
          "For two equal distance halves covered at speeds v₁ = 30 km/h and v₂ = 70 km/h, average speed is the harmonic mean: v_avg = 2v₁v₂ / (v₁ + v₂) = (2 × 30 × 70) / (30 + 70) = 4200 / 100 = 42 km/h.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML016 (Q16)",
        formulaNote: "v_avg = 2v₁v₂/(v₁+v₂) = 2(30)(70)/100 = 42 km/h",
      },
      {
        Question_ID: "Q017",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "Select the correct statements from the following: S1. Average velocity is path length divided by time interval. S2. In general, average speed ≥ |average velocity|. S3. A particle moving in a given direction with a non-zero velocity can have zero speed. S4. The magnitude of average velocity is the average speed.",
        Option_A: "S1",
        Option_B: "S2",
        Option_C: "S3",
        Option_D: "S4",
        Correct_Ans: "B",
        Explanation:
          "Average speed = path length / Δt and |average velocity| = |displacement| / Δt. Since path length ≥ |displacement|, average speed ≥ |average velocity| is always true (statement S2).",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML017 (Q17)",
        formulaNote: "Distance ≥ |Displacement| ⇒ Average speed ≥ |Average velocity| (S2)",
      },
      {
        Question_ID: "Q018",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "The magnitude of average velocity is equal to the average speed when a particle moves:",
        Option_A: "on a curved path",
        Option_B: "in the same direction",
        Option_C: "with constant acceleration",
        Option_D: "with constant retardation",
        Correct_Ans: "B",
        Explanation:
          "Magnitude of displacement equals distance travelled if and only if the particle moves along a straight line in the same direction without reversing direction. Thus |average velocity| = average speed when moving in the same direction.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML018 (Q18)",
        formulaNote: "|v_avg| = speed_avg ⇔ unidirectional straight-line motion",
      },
      {
        Question_ID: "Q019",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A man walks for some time 't' with velocity (v) due east. Then he walks for same time 't' with velocity (v) due north. The average speed of the man is:",
        Option_A: "2v",
        Option_B: "√2 v",
        Option_C: "v",
        Option_D: "v / √2",
        Correct_Ans: "C",
        Explanation:
          "Total distance travelled = vt + vt = 2vt, and total time taken = t + t = 2t. Therefore, average speed = Total distance / Total time = 2vt / (2t) = v.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML019 (Q19)",
        formulaNote: "Average speed = (vt + vt) / (t + t) = v",
      },
      {
        Question_ID: "Q020",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Kinematics",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A car travels a distance d on a straight road in two hours and then returns to the starting point in next three hours. Its average speed and average velocity is:",
        Option_A: "d/5, 0",
        Option_B: "2d/5, 0",
        Option_C: "5d/6, d/5",
        Option_D: "none of these",
        Correct_Ans: "B",
        Explanation:
          "Total distance covered = d + d = 2d in total time = 2 + 3 = 5 hours, so average speed = 2d / 5. Since the car returns to its starting point, net displacement = 0, so average velocity = 0.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PML020 (Q20)",
        formulaNote: "v_speed = (d+d)/(2+3) = 2d/5; v_vel = 0/5 = 0",
      },
    ],
  },
  {
    id: "telegram-bot-pac103-109",
    title: "Telegram Bot Batch — AC Circuits (PAC103–PAC109, NEET 2020–2022)",
    topic: "Current Electricity",
    difficultyMode: "Easy",
    description:
      "7 verified AC circuit & LCR resonance questions (Q9–Q15 / PAC103–PAC109) from your @QuestionBankGradexBot Telegram upload, complete with standalone SVGs Q004.svg and Q005.svg.",
    svgs: TELEGRAM_AC_CIRCUITS_SVGS,
    questions: [
      {
        Question_ID: "Q001",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A circuit when connected to an AC source of 12 V gives a current of 0.2 A. The same circuit when connected to a DC source of 12 V, gives a current of 0.4 A. The circuit is:",
        Option_A: "series LR",
        Option_B: "series RC",
        Option_C: "series LC",
        Option_D: "series LCR",
        Correct_Ans: "A",
        Explanation:
          "With DC source (12 V), steady current I_dc = 0.4 A flows, so no capacitor can be in series (a capacitor blocks steady DC). Thus resistance R = 12 / 0.4 = 30 Ω. With AC source (12 V), impedance Z = 12 / 0.2 = 60 Ω > R, showing inductive reactance X_L is in series with R. Hence the circuit is a series LR circuit.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PAC103 (Q9)",
        formulaNote: "R = V_dc/I_dc = 30 Ω; Z = V_ac/I_ac = 60 Ω > R ⇒ series LR",
      },
      {
        Question_ID: "Q002",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A 40 μF capacitor is connected to a 200 V, 50 Hz ac supply. The rms value of the current in the circuit is, nearly:",
        Option_A: "25.1 A",
        Option_B: "1.7 A",
        Option_C: "2.05 A",
        Option_D: "2.5 A",
        Correct_Ans: "D",
        Explanation:
          "Capacitive reactance X_C = 1 / (2πfC). Therefore rms current I_rms = V_rms / X_C = V_rms × 2πfC = 200 × 2 × 3.1416 × 50 × (40 × 10⁻⁶) = 2.51 A ≈ 2.5 A.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PAC104 (Q10 · NEET 2020)",
        formulaNote: "I_rms = 2πfC · V_rms = 200 × 100π × 40×10⁻⁶ = 2.51 A ≈ 2.5 A",
      },
      {
        Question_ID: "Q003",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A series LCR circuit is connected to an ac voltage source. When L is removed from the circuit, the phase difference between current and voltage is π/3. If instead C is removed from the circuit, the phase difference is again π/3 between current and voltage. The power factor of the circuit is:",
        Option_A: "−1.0",
        Option_B: "zero",
        Option_C: "0.5",
        Option_D: "1.0",
        Correct_Ans: "D",
        Explanation:
          "When L is removed, tan φ₁ = X_C / R = tan(π/3). When C is removed, tan φ₂ = X_L / R = tan(π/3). Hence X_L = X_C, so the series LCR circuit is at resonance (Z = R, net phase angle φ = 0). Power factor cos φ = R / Z = 1.0.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PAC105 (Q11)",
        formulaNote: "X_C/R = X_L/R = tan(π/3) ⇒ X_L = X_C ⇒ cos φ = R/Z = 1.0",
      },
      {
        Question_ID: "Q004",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A light bulb and an inductor coil are connected to an ac source through a key as shown in the figure below. The key is closed and after sometime an iron rod is inserted into the interior of the inductor. The glow of the light bulb:",
        Option_A: "decreases",
        Option_B: "remains unchanged",
        Option_C: "will fluctuate",
        Option_D: "increases",
        Correct_Ans: "A",
        Explanation:
          "Inserting a ferromagnetic iron rod inside the inductor coil increases its magnetic permeability μ_r and inductance L, which increases inductive reactance X_L = ωL and circuit impedance Z = √(R² + X_L²). Consequently, the rms current I = V / Z decreases, so the glow of the light bulb decreases.",
        Image_File: "Q004.svg",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PAC106 (Q12 · NEET 2020 Covid-19)",
        formulaNote: "Iron core ↑ L ⇒ ↑ X_L = ωL ⇒ ↓ I_rms = V/√(R²+X_L²) ⇒ glow decreases",
      },
      {
        Question_ID: "Q005",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "An inductor of inductance L, a capacitor of capacitance C and a resistor of resistance 'R' are connected in series to an ac source of potential difference 'V' volts as shown in figure. Potential difference across L, C and R is 40 V, 10 V and 40 V, respectively. The amplitude of current flowing through LCR series circuit is 10√2 A. The impedance of the circuit is:",
        Option_A: "4√2 Ω",
        Option_B: "5/√2 Ω",
        Option_C: "4 Ω",
        Option_D: "5 Ω",
        Correct_Ans: "D",
        Explanation:
          "Net rms source voltage V_rms = √(V_R² + (V_L − V_C)²) = √(40² + (40 − 10)²) = √(1600 + 900) = 50 V. Given peak current I₀ = 10√2 A, the rms current is I_rms = I₀ / √2 = 10 A. Therefore impedance Z = V_rms / I_rms = 50 / 10 = 5 Ω.",
        Image_File: "Q005.svg",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PAC107 (Q13 · NEET 2021)",
        formulaNote: "V_rms = √(40²+(40−10)²) = 50 V; I_rms = 10√2/√2 = 10 A; Z = 50/10 = 5 Ω",
      },
      {
        Question_ID: "Q006",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A series LCR circuit containing 5.0 H inductor, 80 μF capacitor and 40 Ω resistor is connected to 230 V variable frequency ac source. The angular frequencies of the source at which power transferred to the circuit is half the power at the resonant angular frequency are likely to be:",
        Option_A: "25 rad/s and 75 rad/s",
        Option_B: "50 rad/s and 25 rad/s",
        Option_C: "46 rad/s and 54 rad/s",
        Option_D: "42 rad/s and 58 rad/s",
        Correct_Ans: "C",
        Explanation:
          "Resonant angular frequency ω₀ = 1 / √(LC) = 1 / √(5.0 × 80 × 10⁻⁶) = 1 / 0.02 = 50 rad/s. Bandwidth Δω = R / L = 40 / 5.0 = 8 rad/s. Half-power angular frequencies are ω₁ = ω₀ − Δω/2 = 50 − 4 = 46 rad/s and ω₂ = ω₀ + Δω/2 = 50 + 4 = 54 rad/s.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PAC108 (Q14)",
        formulaNote: "ω₀ = 1/√(LC) = 50 rad/s; Δω = R/L = 8 rad/s; ω₁,₂ = 50 ± 4 = 46, 54 rad/s",
      },
      {
        Question_ID: "Q007",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question: "The peak voltage of the ac source is equal to:",
        Option_A: "the rms value of the ac source",
        Option_B: "√2 times the rms value of the ac source",
        Option_C: "1/√2 time the rms value of the ac source",
        Option_D: "the value of voltage supplied to the circuit",
        Correct_Ans: "B",
        Explanation:
          "For a sinusoidal alternating voltage V = V₀ sin(ωt), the rms voltage is V_rms = V₀ / √2. Therefore, the peak voltage V₀ is equal to √2 times the rms value of the ac source.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PAC109 (Q15 · NEET 2022)",
        formulaNote: "V₀ = √2 · V_rms",
      },
    ],
  },
  {
    id: "electronic-devices-pse036-047",
    title: "Electronic Devices — Junction Diodes & Rectifiers (PSE036–PSE047)",
    topic: "Electronic Devices",
    difficultyMode: "Easy",
    description:
      "12 verified JEE Main Physics MCQs on p-n junction biasing, ideal diode networks, depletion layer field, and full-wave rectifiers with 7 standalone SVG circuit diagrams.",
    svgs: ELECTRONIC_DEVICES_SVGS,
    questions: [
      {
        Question_ID: "Q001",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Electronic Devices",
        Difficulty: "Easy",
        Language: "en",
        Question: "Which of the following diode is reverse biased:",
        Option_A: "Circuit (A)",
        Option_B: "Circuit (B)",
        Option_C: "Circuit (C)",
        Option_D: "Circuit (D)",
        Correct_Ans: "C",
        Explanation:
          "A diode is reverse biased when Vp < Vn. In (A) Vp = 0 V, Vn = −5 V (forward); in (B) Vp = 10 V, Vn = 5 V (forward); in (C) Vp = −10 V, Vn = 0 V ⇒ Vp < Vn (reverse biased); in (D) Vp = −5 V, Vn = −12 V (forward).",
        Image_File: "",
        OptA_Image_File: "Q001_A.svg",
        OptB_Image_File: "Q001_B.svg",
        OptC_Image_File: "Q001_C.svg",
        OptD_Image_File: "Q001_D.svg",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PSE036",
        formulaNote: "Reverse bias condition: V_p < V_n",
      },
      {
        Question_ID: "Q002",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Electronic Devices",
        Difficulty: "Medium",
        Language: "en",
        Question: "Find V_AB from the given circuit:",
        Option_A: "10 V",
        Option_B: "20 V",
        Option_C: "30 V",
        Option_D: "none",
        Correct_Ans: "A",
        Explanation:
          "Since node A is at higher potential than node B, the ideal diode is forward biased (short circuit). The two 10 Ω resistors between A and B are in parallel: R_AB = 10 || 10 = 5 Ω. Total R = 10 + 5 = 15 Ω, so I = 30/15 = 2 A, and V_AB = 2 × 5 = 10 V.",
        Image_File: "Q002.svg",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PSE037",
        formulaNote: "R_AB = 10 || 10 = 5 Ω; V_AB = 30 × 5 / (10 + 5) = 10 V",
      },
      {
        Question_ID: "Q003",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Electronic Devices",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "Assuming that the junction diode is ideal then the current through the diode is:",
        Option_A: "200 mA",
        Option_B: "20 mA",
        Option_C: "2 mA",
        Option_D: "zero",
        Correct_Ans: "B",
        Explanation:
          "Here Vp = 3 V and Vn = 1 V, so the ideal diode is forward biased (zero resistance). Current I = (3 − 1) / 100 = 2 / 100 = 0.02 A = 20 mA.",
        Image_File: "Q003.svg",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PSE038",
        formulaNote: "I = (V_p − V_n) / R = (3 − 1) / 100 = 20 mA",
      },
      {
        Question_ID: "Q004",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Electronic Devices",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "The resistance of a reverse biased p-n junction diode is about:",
        Option_A: "1 ohm",
        Option_B: "10² ohm",
        Option_C: "10³ ohm",
        Option_D: "10⁶ ohm",
        Correct_Ans: "D",
        Explanation:
          "Under reverse bias, the depletion layer widens and majority carrier flow is blocked, giving a very high resistance of about 10⁶ Ω.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PSE039",
        formulaNote: "R_reverse ≈ 10⁶ Ω",
      },
      {
        Question_ID: "Q005",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Electronic Devices",
        Difficulty: "Medium",
        Language: "en",
        Question: "Current I in the circuit will be:",
        Option_A: "5/40 A",
        Option_B: "5/50 A",
        Option_C: "5/10 A",
        Option_D: "5/20 A",
        Correct_Ans: "B",
        Explanation:
          "With the positive terminal of the 5 V battery on the left, the top diode is reverse biased (open circuit) while the middle diode is forward biased (conducts). Total R = 20 + 30 = 50 Ω, so I = 5/50 A.",
        Image_File: "Q005.svg",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PSE040",
        formulaNote: "I = V / (R₁ + R₂) = 5 / (20 + 30) = 5/50 A",
      },
      {
        Question_ID: "Q006",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Electronic Devices",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "In a p-n junction the depletion layer of thickness 10⁻⁶ m has potential across it is 0.1 V. The average electric field is (V/m):",
        Option_A: "10⁷",
        Option_B: "10⁻⁶",
        Option_C: "10⁵",
        Option_D: "10⁻⁵",
        Correct_Ans: "C",
        Explanation: "Average electric field E = V / d = 0.1 / 10⁻⁶ = 10⁵ V/m.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PSE041",
        formulaNote: "E = V / d = 0.1 / 10⁻⁶ = 10⁵ V/m",
      },
      {
        Question_ID: "Q007",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Electronic Devices",
        Difficulty: "Easy",
        Language: "en",
        Question: "In an unbiased p-n junction:",
        Option_A: "high potential is at n side and low potential is at p side.",
        Option_B: "high potential is at p side and low potential is at n side.",
        Option_C: "p and n both are at same potential.",
        Option_D: "undetermined.",
        Correct_Ans: "A",
        Explanation:
          "Diffusion of electrons and holes leaves positive donor ions on the n-side and negative acceptor ions on the p-side, placing the n-side at higher potential and the p-side at lower potential.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PSE042",
        formulaNote: "Donor ions (+ on n-side) ⇒ V_n > V_p",
      },
      {
        Question_ID: "Q008",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Electronic Devices",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "On increasing the reverse bias to a large value in p-n junction diode then value of current:",
        Option_A: "remains fixed",
        Option_B: "increases slowly",
        Option_C: "decreases slowly",
        Option_D: "suddenly increases",
        Correct_Ans: "D",
        Explanation:
          "At breakdown voltage (Zener or avalanche breakdown), a large number of electron-hole pairs are generated and reverse current suddenly increases sharply.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PSE043",
        formulaNote: "Reverse breakdown ⇒ sudden current surge",
      },
      {
        Question_ID: "Q009",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Electronic Devices",
        Difficulty: "Easy",
        Language: "en",
        Question: "Reverse bias applied to a junction diode:",
        Option_A: "lowers the potential barrier.",
        Option_B: "raises the potential barrier.",
        Option_C: "increases the majority carrier current.",
        Option_D: "increases the minority carrier current.",
        Correct_Ans: "B",
        Explanation:
          "Applying reverse bias adds to the built-in barrier potential (V_eff = V_B + V_R), raising the potential barrier and widening the depletion region.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PSE044",
        formulaNote: "V_eff = V_B + V_R (barrier height increases)",
      },
      {
        Question_ID: "Q010",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Electronic Devices",
        Difficulty: "Easy",
        Language: "en",
        Question: "Correct statement for diode is:",
        Option_A: "in full wave rectifier both diodes work alternatively.",
        Option_B: "in full wave rectifier both diodes work simultaneously.",
        Option_C:
          "efficiency of full wave rectifier and half wave rectifier is same.",
        Option_D: "full wave rectifier is bidirectional.",
        Correct_Ans: "A",
        Explanation:
          "In a full-wave rectifier, one diode conducts during the positive half-cycle while the other is reverse biased, and vice versa during the negative half-cycle; hence both diodes work alternatively.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PSE045",
        formulaNote: "D₁ and D₂ conduct on alternate half-cycles",
      },
      {
        Question_ID: "Q011",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Electronic Devices",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "When a junction diode is reverse biased, the flow of current across the junction is mainly due to:",
        Option_A: "diffusion of charges",
        Option_B: "depends upon the nature of material",
        Option_C: "drift of charges",
        Option_D: "both drift and diffusion of charges",
        Correct_Ans: "C",
        Explanation:
          "Under reverse bias, majority-carrier diffusion is blocked; the small reverse saturation current flows mainly due to the drift of minority carriers across the depletion region.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PSE046",
        formulaNote: "Reverse saturation current I_s = minority carrier drift",
      },
      {
        Question_ID: "Q012",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Electronic Devices",
        Difficulty: "Easy",
        Language: "en",
        Question: "The width of depletion region in a p-n junction diode:",
        Option_A: "increases when reverse bias is applied.",
        Option_B: "increases when a forward bias is applied.",
        Option_C: "decreases when a reverse bias is applied.",
        Option_D: "remains the same irrespective of the bias voltage.",
        Correct_Ans: "A",
        Explanation:
          "Reverse bias pulls majority charge carriers away from the junction, increasing the width of the depletion region.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "PSE047",
        formulaNote: "d ∝ √(V_B + V_R)",
      },
    ],
  },
  {
    id: "experimental-skills-work-order-120",
    title: "Experimental Skills — Metrology & Lab Instruments (#120 Hard)",
    topic: "Experimental Skills",
    difficultyMode: "Hard",
    description:
      "Precision Vernier calipers, screw gauge zero-error corrections, and fractional error propagation with vector scale SVG diagrams.",
    svgs: EXPERIMENTAL_SKILLS_SVGS,
    questions: [
      {
        Question_ID: "Q001",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Experimental Skills",
        Difficulty: "Hard",
        Language: "en",
        Question:
          "In the shown Vernier calipers, 10 Vernier scale divisions coincide with 9 main scale divisions (1 MSD = 0.1 cm). If the zero of the Vernier scale lies just past 2.1 cm and the 4th Vernier division coincides with a main scale division, the measured length is:",
        Option_A: "2.14 cm",
        Option_B: "2.04 cm",
        Option_C: "2.16 cm",
        Option_D: "2.40 cm",
        Correct_Ans: "A",
        Explanation:
          "Least count LC = 1 MSD − 1 VSD = 0.1 cm × (1 − 9/10) = 0.01 cm. Reading = MSR + (VSR × LC) = 2.1 cm + 4 × 0.01 cm = 2.14 cm.",
        Image_File: "Q001.svg",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "EXP101",
        formulaNote: "L = MSR + n × LC = 2.1 + 4(0.01) = 2.14 cm",
      },
      {
        Question_ID: "Q002",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Experimental Skills",
        Difficulty: "Hard",
        Language: "en",
        Question:
          "The time period of a simple pendulum is T = 2π√(L/g). Measured length L = 20.0 cm with 1 mm accuracy and time for 100 oscillations is 90 s measured with a watch of 1 s resolution. The percentage error in determination of g is:",
        Option_A: "2.7%",
        Option_B: "1.6%",
        Option_C: "3.2%",
        Option_D: "2.2%",
        Correct_Ans: "A",
        Explanation:
          "g = 4π²L / T² ⇒ Δg/g = ΔL/L + 2(Δt/t) = (0.1/20.0) + 2(1/90) = 0.005 + 0.0222 = 0.0272 ≈ 2.7%.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "EXP102",
        formulaNote: "Δg/g × 100 = (0.1/20 + 2×1/90)×100 = 2.72%",
      },
    ],
  },
  {
    id: "current-electricity-ac-impedance",
    title: "Current Electricity — Impedance & Resonance Curves (Q001–Q009)",
    topic: "Current Electricity",
    difficultyMode: "Easy",
    description:
      "9 verified impedance, phase angle, and RLC resonance problems mapped to the approved Current Electricity taxonomy with 2 publication-grade frequency response graphs.",
    svgs: CURRENT_ELECTRICITY_SVGS,
    questions: [
      {
        Question_ID: "Q001",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A resonant A.C. circuit contains a capacitor of capacitance 10⁻⁶ F and an inductor of 10⁻⁴ H. The frequency of electrical oscillations will be:",
        Option_A: "10⁵ Hz",
        Option_B: "10 Hz",
        Option_C: "10⁵ / (2π) Hz",
        Option_D: "10 / (2π) Hz",
        Correct_Ans: "C",
        Explanation:
          "Resonant frequency f = 1 / (2π√(LC)) = 1 / (2π√(10⁻⁴ × 10⁻⁶)) = 1 / (2π × 10⁻⁵) = 10⁵ / (2π) Hz.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "AC001",
        formulaNote: "f = 1 / (2π√(LC))",
      },
      {
        Question_ID: "Q002",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A resistance of 300 Ω and an inductance of (1/π) henry are connected in series to an A.C. voltage of 20 volts and 200 Hz frequency. The phase angle between the voltage and current is:",
        Option_A: "tan⁻¹(4/3)",
        Option_B: "tan⁻¹(3/4)",
        Option_C: "tan⁻¹(3/2)",
        Option_D: "tan⁻¹(2/3)",
        Correct_Ans: "A",
        Explanation:
          "Inductive reactance XL = 2πfL = 2π × 200 × (1/π) = 400 Ω. Phase angle φ = tan⁻¹(XL / R) = tan⁻¹(400 / 300) = tan⁻¹(4/3).",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "AC002",
        formulaNote: "φ = tan⁻¹(2πfL / R) = tan⁻¹(4/3)",
      },
      {
        Question_ID: "Q003",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "The graphs given below depict the dependence of two reactive impedances X₁ and X₂ on the frequency of the alternating e.m.f. applied individually to them. We can then say that:",
        Option_A: "X₁ is an inductor and X₂ is a capacitor",
        Option_B: "X₁ is a resistor and X₂ is a capacitor",
        Option_C: "X₁ is a capacitor and X₂ is an inductor",
        Option_D: "X₁ is an inductor and X₂ is a resistor",
        Correct_Ans: "C",
        Explanation:
          "Capacitive reactance XC = 1/(2πfC) is inversely proportional to frequency (hyperbolic curve, X₁). Inductive reactance XL = 2πfL is directly proportional to frequency (straight line through origin, X₂). Thus X₁ is a capacitor and X₂ is an inductor.",
        Image_File: "Q003.svg",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "AC003",
        formulaNote: "X_C ∝ 1/f (hyperbola), X_L ∝ f (linear)",
      },
      {
        Question_ID: "Q004",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Medium",
        Language: "en",
        Question:
          "A 12 ohm resistor and a 0.21 henry inductor are connected in series to an AC source operating at 20 volts, 50 cycle/second. The phase angle between the current and the source voltage is:",
        Option_A: "30°",
        Option_B: "40°",
        Option_C: "80°",
        Option_D: "90°",
        Correct_Ans: "C",
        Explanation:
          "Inductive reactance XL = 2πfL = 2 × (22/7) × 50 × 0.21 = 66 Ω. Phase angle tan φ = XL / R = 66 / 12 = 5.5, so φ = tan⁻¹(5.5) ≈ 79.7° ≈ 80°.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "AC004",
        formulaNote: "tan φ = 66 / 12 = 5.5 ⇒ φ ≈ 80°",
      },
      {
        Question_ID: "Q005",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A 110 V, 60 W lamp is run from a 220 V AC mains using a capacitor in series with the lamp, instead of a resistor then the voltage across the capacitor is about:",
        Option_A: "110 V",
        Option_B: "190 V",
        Option_C: "220 V",
        Option_D: "311 V",
        Correct_Ans: "B",
        Explanation:
          "In a series RC circuit, V² = VR² + VC². Given V = 220 V and VR = 110 V, VC = √(220² − 110²) = 110√3 ≈ 190.5 V ≈ 190 V.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "AC005",
        formulaNote: "V_C = √(220² − 110²) ≈ 190 V",
      },
      {
        Question_ID: "Q006",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "The resistance that must be connected in series with inductance of 0.2 H in order that the phase difference between current and e.m.f. may be 45° when the frequency is 50 Hz, is:",
        Option_A: "6.28 ohm",
        Option_B: "62.8 ohm",
        Option_C: "628 ohm",
        Option_D: "31.4 ohm",
        Correct_Ans: "B",
        Explanation:
          "Since tan φ = XL / R and φ = 45°, tan 45° = 1 ⇒ R = XL = 2πfL = 2 × 3.14 × 50 × 0.2 = 62.8 Ω.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "AC006",
        formulaNote: "R = 2πfL = 62.8 Ω",
      },
      {
        Question_ID: "Q007",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "A student connects a long air cored coil of manganin wire to a 100 V D.C. supply and records a current of 25 amp. When the same coil is connected across 100 V, 50 Hz a.c. the current reduces to 20 A, the reactance of the coil is:",
        Option_A: "4 Ω",
        Option_B: "3 Ω",
        Option_C: "5 Ω",
        Option_D: "None",
        Correct_Ans: "B",
        Explanation:
          "With D.C., R = V / I_dc = 100 / 25 = 4 Ω. With A.C., Z = V / I_ac = 100 / 20 = 5 Ω. Since Z² = R² + XL², XL = √(5² − 4²) = 3 Ω.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "AC007",
        formulaNote: "X_L = √(Z² − R²) = √(5² − 4²) = 3 Ω",
      },
      {
        Question_ID: "Q008",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Medium",
        Language: "en",
        Question:
          "The graph shows variation of I with f for a series R-L-C network. Keeping L and C constant, if R decreases: (a) Maximum current (Im) increases (b) Sharpness of the graph increases (c) Quality factor increases (d) Band width increases",
        Option_A: "a, b, c",
        Option_B: "b, c, d",
        Option_C: "c, d, a",
        Option_D: "All",
        Correct_Ans: "A",
        Explanation:
          "At resonance, Im = V / R increases as R decreases. Quality factor Q = (1/R)√(L/C) increases, so sharpness increases. Bandwidth Δf = R / (2πL) decreases. Hence (a), (b), and (c) are correct.",
        Image_File: "Q008.svg",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "AC008",
        formulaNote: "I_m = V/R ↑, Q = (1/R)√(L/C) ↑, Δf = R/(2πL) ↓",
      },
      {
        Question_ID: "Q009",
        Course: "JEE Main",
        Subject: "Physics",
        Sub_Subject: "",
        Topic: "Current Electricity",
        Difficulty: "Easy",
        Language: "en",
        Question:
          "Alternating current is flowing in inductance L and resistance R. The frequency of source is ω/2π. Which of the following statement is correct:",
        Option_A: "For low frequency the limiting value of impedance is L.",
        Option_B: "For high frequency the limiting value of impedance is ωL.",
        Option_C: "For high frequency the limiting value of impedance is R.",
        Option_D: "For low frequency the limiting value of impedance is ωL.",
        Correct_Ans: "B",
        Explanation:
          "Impedance of an LR circuit is Z = √(R² + (ωL)²). As ω → ∞ (high frequency), ωL ≫ R, so Z → ωL. As ω → 0 (low frequency), Z → R.",
        Image_File: "",
        OptA_Image_File: "",
        OptB_Image_File: "",
        OptC_Image_File: "",
        OptD_Image_File: "",
        Explanation_Image_File: "",
        Also_Link_Courses: "",
        sourceRef: "AC009",
        formulaNote: "lim(ω→∞) √(R² + ω²L²) = ωL",
      },
    ],
  },
];

export function buildMasterPrompt(config: {
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  languageMode: LanguageMode;
  startId: string;
  diagramFormat: DiagramFormat;
  targetSetSize?: number;
}): string {
  const subject = getSubjectForTopic(config.topic);
  const subjectTopics = getTopicsForSubject(subject);
  const mathCode = getMathWorkOrderCode(config.topic, config.difficultyMode);
  const langLabel =
    config.languageMode === "en+hi" ? "Bilingual en + hi" : "en ONLY";
  const ext = `.${config.diagramFormat}`;
  const setSize = config.targetSetSize || getRecommendedSetSize(subject, config.difficultyMode, 20);

  return `You are an expert JEE Main ${subject} content engineer, technical SVG illustrator, and Python automation developer.

I am uploading a PDF/image containing ${subject} MCQ questions. Convert them into a 100% upload-ready Excel workbook (\`<Topic>_<Difficulty>_<StartID>-<EndID>.xlsx\`) and matching diagram bundle (\`<Topic>_<Difficulty>_<StartID>-<EndID>.zip\`) with identical base filenames using ONE ready-to-run Google Colab Python script.

---
### 1. TARGET SET CONFIGURATION (FILL BEFORE RUNNING)
- Target Subject: ${subject}
- Target Topic: ${config.topic}${mathCode ? ` [${mathCode}]` : ""}
- Target Difficulty Mode: ${config.difficultyMode}
- Language(s): ${langLabel}
- Start Question_ID From: ${config.startId}
- Target Questions Per Set (Admin Rule): ${setSize}
- Diagram Format inside matching .zip: ${ext}

---
### 2. STRICT COURSE, SUBJECT & TOPIC TAXONOMY
Use these EXACT strings (case-sensitive, zero typos, zero trailing spaces):
- Course: \`JEE Main\`
- Subject: \`${subject}\`
- Sub_Subject: \`\` (MUST be blank / empty string — NEVER write "None")
- Approved ${subject} Topic Names (ONLY use one of these ${subjectTopics.length} exact strings):
${subjectTopics.map((t, i) => `  ${i + 1}. \`${t}\``).join("\n")}

---
### 3. STRICT QUESTION CAP, ID SEQUENCING & DIFFICULTY RULES
- **Dynamic Question_ID Sequencing (Never Repeat):** Start numbering strictly from \`Start Question_ID From\` specified in Section 1 (\`${config.startId}\`) and increment sequentially by +1 while preserving prefix and zero-padding (e.g., Set 1: \`Q001\`–\`Q020\`, Set 2: \`Q021\`–\`Q040\`, Set 3: \`Q041\`–\`Q060\`).
- Target **${setSize} unique Question_IDs per \`.xlsx\` file** (configurable by Admin, e.g. 20 or 10 for Hard sets).
- Both generated files MUST have the exact same base filename: \`<Topic>_<Difficulty>_<StartID>-<EndID>.xlsx\` and \`<Topic>_<Difficulty>_<StartID>-<EndID>.zip\`.
- If Bilingual (\`en\` + \`hi\`) is requested, each question gets TWO consecutive rows sharing the EXACT same \`Question_ID\` (first row \`Language = en\`, second row \`Language = hi\`) and identical image filenames in columns \`O\`–\`T\`.
- Difficulty column values MUST be strictly one of: \`Easy\`, \`Medium\`, \`Hard\`.
  - If Target Difficulty Mode is \`Easy\`, \`Medium\`, or \`Hard\`: tag all rows accordingly.
  - If Target Difficulty Mode is \`Mixed 20/60/20\`: assign **20% Easy, 60% Medium, 20% Hard** across the ${setSize} questions.

---
### 4. EXACT 21-COLUMN EXCEL TEMPLATE SCHEMA
The generated \`.xlsx\` file MUST have:
- Sheet name: \`Template\`
- Exact 21 column headers in Row 1 (\`A1:U1\`):
  1. \`Question_ID\`
  2. \`Course\`
  3. \`Subject\`
  4. \`Sub_Subject\`
  5. \`Topic\`
  6. \`Difficulty\`
  7. \`Language\`
  8. \`Question\`
  9. \`Option_A\`
  10. \`Option_B\`
  11. \`Option_C\`
  12. \`Option_D\`
  13. \`Correct_Ans\` (strictly single uppercase letter: \`A\`, \`B\`, \`C\`, or \`D\`)
  14. \`Explanation\` (clear, concise, step-by-step verified solution)
  15. \`Image_File\`
  16. \`OptA_Image_File\`
  17. \`OptB_Image_File\`
  18. \`OptC_Image_File\`
  19. \`OptD_Image_File\`
  20. \`Explanation_Image_File\`
  21. \`Also_Link_Courses\` (leave blank unless specified)

---
### 5. CRITICAL DATABASE & FORMATTING CONSTRAINTS (ZERO UPLOAD ERRORS)
- **NEVER put raw \`<svg>\` or HTML markup inside \`Question\`, \`Option_A\`–\`Option_D\`, or \`Explanation\`!** The backend MySQL database uses short \`VARCHAR\` columns (\`opt_a\`, \`opt_b\`, etc.) and will throw \`Data truncation: Data too long\` if long markup is placed there.
- Keep \`Option_A\`–\`Option_D\` concise (well under 200 characters). If options themselves are diagrams/graphs, set option text to short labels like \`Graph (A)\`, \`Graph (B)\`, \`Graph (C)\`, \`Graph (D)\` and place exact filenames matching that row's \`Question_ID\` in \`OptA_Image_File\`–\`OptD_Image_File\` (e.g., \`<Question_ID>_A${ext}\`, \`<Question_ID>_B${ext}\`, \`<Question_ID>_C${ext}\`, \`<Question_ID>_D${ext}\`).
- Place question diagram filenames in \`Image_File\` (e.g., \`<Question_ID>${ext}\`) and explanation diagram filenames in \`Explanation_Image_File\` (e.g., \`<Question_ID>_exp${ext}\`).
- **Mandatory LaTeX Format for ALL Equations & Math Symbols:** Wrap EVERY mathematical expression, power, subscript, fraction, binomial coefficient, radical, summation, integral, Greek letter, set symbol, and inequality in inline \`$...$\` LaTeX inside \`Question\`, \`Option_A\`–\`Option_D\`, and \`Explanation\` (e.g., \`$x^7$\`, \`$\\left(2x - \\frac{1}{x}\\right)^n$\`, \`\${}^{18}C_{r-2} + 2\\cdot{}^{18}C_{r-1} + {}^{18}C_r \\ge {}^{20}C_{13}\$\`, \`$\\binom{99}{97}$\`, \`$2\\sqrt{2} - 5$\`, \`$T_{r+1}$\`). **NEVER** use Unicode superscripts/subscripts (\`²\`, \`³\`, \`¹⁸\`, \`₁\`, \`₂\`) or raw un-delimited math outside \`$...$\`.
- **Special Question Cell Formats (MANDATORY whenever such questions appear — preserve \`\\n\` line breaks inside the Question cell):**
  - **Assertion (A) / Reason (R):** Put \`Assertion (A):\` and \`Reason (R):\` each on its own separate line (NEVER on the same line):
    \`Given below are two statements: one is labelled as Assertion (A) and the other is labelled as Reason (R).\\nAssertion (A): ...\\nReason (R): ...\\nIn the light of the above statements, choose the correct answer from the options given below:\`
  - **Statement I / Statement II:** Put \`Statement I:\` and \`Statement II:\` each on its own separate line inside the Question cell.
  - **Match the following (List-I / List-II):** Put both lists in ONE Markdown table inside the Question cell with header \`| List-I | List-II |\`, mandatory separator \`|---|---|\`, and one row per pair using \`(A)\`–\`(D)\` on the left and \`(I)\`–\`(IV)\` on the right (matching \`A-IV, B-II, C-I, D-III\` in options). Never omit \`|---|---|\` and never write separate Column I / Column II blocks.
  - **Bold emphasis words:** Wrap emphasized negation/qualifier words in double asterisks inside the Question cell: \`**NOT**\`, \`**EXCEPT**\`, \`**INCORRECT**\`.
- Every single filename referenced in columns \`O\`–\`T\` MUST exist inside the matching \`.zip\` file at the root level with an exact case-sensitive match.

---
### 6. HYPER-REALISTIC SVG DIAGRAM STANDARDS (ZERO ERRORS)
For EVERY question, option, or explanation that contains a figure/graph/geometry/diagram in the uploaded PDF/image:
- Recreate the diagram as a clean, publication-grade, technically accurate **SVG** with:
  - Soft shaded card backdrop (\`linearGradient\` background, rounded corners, crisp border) and namespaced \`<defs>\` IDs prefixed by \`<Question_ID>\` (e.g., \`id='q021-bg'\`).
  - Accurate technical notation (${
    subject === "Mathematics"
      ? "Cartesian/3D coordinate axes with arrowheads, conics, shaded bounded regions, Venn diagrams, vectors, geometric vertices/angles, and probability trees"
      : "resistors, batteries with exact + long / − short thick plate polarity, diodes with exact anode/cathode orientation, vectors, axes with arrowheads, shaded areas under curves, lenses/rays, vernier/screw gauge scales"
  }).
  - Crisp typography (\`Segoe UI, Arial, sans-serif\` / \`Georgia, serif\`), properly aligned labels, zero overlapping text, and zero disconnected lines.
  - Valid standalone XML (\`xmlns='http://www.w3.org/2000/svg'\`, explicit \`viewBox\`, \`width\`, \`height\`, every tag closed, no unescaped \`&\` or \`<\` in text).
- If \`.png\` is requested instead of \`.svg\`, auto-convert each SVG to high-DPI PNG (2x scale) inside the Colab script before zipping into the matching \`.zip\`, and use \`.png\` filenames in the Excel sheet.

---
### 7. MANDATORY ${subject.toUpperCase()} & ANSWER VERIFICATION
Before writing the final code:
- Independently solve and mathematically double-check EVERY single question from first principles (do NOT blindly trust printed keys if inconsistent).
- Verify ${
    subject === "Mathematics"
      ? "domains, limits, integration bounds, determinant signs, combinatorial counts, vector/3D projections, and option order (1)->A, (2)->B, (3)->C, (4)->D"
      : "diode orientations, battery polarities, circuit loops, unit conversions, signs, and option order (1)->A, (2)->B, (3)->C, (4)->D"
  }.

---
### 8. REQUIRED OUTPUT FORMAT
Provide:
1. A brief **Verified Answer Key & Audit Table** (\`Question_ID | Source # | Difficulty | Correct_Ans | Linked Image Files | Key Formula\`).
2. **ONE complete, self-contained Google Colab Python cell** (using \`openpyxl\` and \`zipfile\`, plus \`cairosvg\` only if \`.png\` is selected) that:
   - Generates \`<Topic>_<Difficulty>_<StartID>-<EndID>.xlsx\` with exact sheet name \`Template\`, bold styled header row, all 21 columns \`A\`–\`U\`, and built-in validation checks.
   - Generates \`<Topic>_<Difficulty>_<StartID>-<EndID>.zip\` (exact same base filename as the Excel file) containing all SVG/PNG diagrams.
   - Automatically triggers \`google.colab.files.download(...)\` for BOTH the \`.xlsx\` file and the matching \`.zip\` file.
   - Must be 100% complete with zero truncation and zero syntax errors.`;
}

export function buildColabPythonScript(
  questions: QuestionRow[],
  svgs: Record<string, string>,
  topic: string,
  difficultyMode: string,
  diagramFormat: DiagramFormat,
  fallbackStartId = "Q001",
  targetSetSize = 20
): string {
  const uniqueIds: string[] = [];
  for (const q of questions) {
    if (q.Question_ID && !uniqueIds.includes(q.Question_ID)) {
      uniqueIds.push(q.Question_ID);
    }
  }
  const actualStartId = uniqueIds[0] || fallbackStartId;
  const actualEndId = uniqueIds[uniqueIds.length - 1] || fallbackStartId;

  const safeTopic = topic.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  const safeDiff =
    difficultyMode === "Mixed 20/60/20"
      ? "Mixed"
      : difficultyMode.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  const baseBundleName = `${safeTopic}_${safeDiff}_${actualStartId}-${actualEndId}`;
  const xlsxFilename = `${baseBundleName}.xlsx`;
  const zipFilename = `${baseBundleName}.zip`;

  const replaceExt = (name: string) => {
    if (!name) return "";
    return diagramFormat === "png"
      ? name.replace(/\.svg$/i, ".png")
      : name.replace(/\.png$/i, ".svg");
  };

  const rowsArray = questions.map((q) => [
    q.Question_ID,
    q.Course,
    q.Subject,
    q.Sub_Subject,
    q.Topic,
    q.Difficulty,
    q.Language,
    q.Question,
    q.Option_A,
    q.Option_B,
    q.Option_C,
    q.Option_D,
    q.Correct_Ans,
    q.Explanation,
    replaceExt(q.Image_File),
    replaceExt(q.OptA_Image_File),
    replaceExt(q.OptB_Image_File),
    replaceExt(q.OptC_Image_File),
    replaceExt(q.OptD_Image_File),
    replaceExt(q.Explanation_Image_File),
    q.Also_Link_Courses,
  ]);

  const rowsJson = JSON.stringify(rowsArray, null, 2);
  const svgsJson = JSON.stringify(svgs, null, 2);

  return `# ==============================================================================
# JEE MAIN ${getSubjectForTopic(topic).toUpperCase()} WORK ORDER GENERATOR (${topic} | ${difficultyMode} | ${actualStartId}-${actualEndId})
# Copy & run this entire cell in Google Colab to build & auto-download:
#   1. ${xlsxFilename} (Sheet: 'Template', 21 verified columns A-U)
#   2. ${zipFilename} (Exact matching filename with ${Object.keys(svgs).length} diagrams in .${diagramFormat} format)
# ==============================================================================
${diagramFormat === "png" ? "!pip install -q openpyxl cairosvg\nimport cairosvg" : "!pip install -q openpyxl"}
import json
import re
import zipfile
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment

HEADERS = ${JSON.stringify(EXCEL_HEADERS)}
EXPECTED_START_ID = "${actualStartId}"
TARGET_SET_SIZE = ${targetSetSize}
APPROVED_TOPICS = ${JSON.stringify(APPROVED_TOPICS)}

ROWS = json.loads(r'''${rowsJson}''')

SVGS = json.loads(r'''${svgsJson}''')

# 1. Build matching diagram bundle (${zipFilename})
zip_filename = "${zipFilename}"
written_files = set()
with zipfile.ZipFile(zip_filename, "w", zipfile.ZIP_DEFLATED) as zf:
    for svg_name, svg_xml in SVGS.items():
        if "${diagramFormat}" == "png":
            out_name = svg_name[:-4] + ".png" if svg_name.endswith(".svg") else svg_name
            png_bytes = cairosvg.svg2png(bytestring=svg_xml.encode("utf-8"), scale=2.0)
            zf.writestr(out_name, png_bytes)
            written_files.add(out_name)
        else:
            zf.writestr(svg_name, svg_xml.encode("utf-8"))
            written_files.add(svg_name)

# 2. Validate strict database, sequential Question_ID & work-order constraints
unique_qids = []
for idx, r in enumerate(ROWS, start=2):
    assert len(r) == 21, f"Row {idx}: Expected 21 columns, got {len(r)}"
    if r[0] not in unique_qids:
        unique_qids.append(r[0])
    assert r[1] == "JEE Main", f"Row {idx}: Invalid Course '{r[1]}'"
    assert r[2] in ("Physics", "Mathematics"), f"Row {idx}: Invalid Subject '{r[2]}'"
    assert r[3] == "", f"Row {idx}: Sub_Subject must be empty string"
    assert r[4] in APPROVED_TOPICS, f"Row {idx}: Topic '{r[4]}' not in approved Physics/Mathematics topics"
    assert r[5] in ("Easy", "Medium", "Hard"), f"Row {idx}: Invalid Difficulty '{r[5]}'"
    assert r[6] in ("en", "hi"), f"Row {idx}: Invalid Language '{r[6]}'"
    assert r[12] in ("A", "B", "C", "D"), f"Row {idx}: Invalid Correct_Ans '{r[12]}'"
    for opt_i, col_name in enumerate(["Option_A", "Option_B", "Option_C", "Option_D"], start=8):
        assert len(r[opt_i]) < 200, f"Row {idx} {col_name} exceeds 200 chars ({len(r[opt_i])})"
        assert "<svg" not in r[opt_i].lower(), f"Row {idx} {col_name} contains raw <svg> markup"
    for img_col in range(14, 20):
        if r[img_col]:
            assert r[img_col] in written_files, f"Row {idx}: Missing diagram '{r[img_col]}' in {zip_filename}"

assert len(unique_qids) <= TARGET_SET_SIZE, f"Work order cap exceeded: {len(unique_qids)} unique questions (max {TARGET_SET_SIZE})"

# Verify exact Start Question_ID and unbroken +1 sequential numbering
if unique_qids:
    assert unique_qids[0] == EXPECTED_START_ID, f"Expected first Question_ID '{EXPECTED_START_ID}', got '{unique_qids[0]}'"
    m = re.match(r"^([A-Za-z]*)(\d+)$", EXPECTED_START_ID)
    if m:
        prefix, start_num, pad = m.group(1), int(m.group(2)), len(m.group(2))
        for offset, qid in enumerate(unique_qids):
            expected_qid = f"{prefix}{str(start_num + offset).zfill(pad)}"
            assert qid == expected_qid, f"Sequential ID mismatch at index {offset}: expected '{expected_qid}', got '{qid}'"

# 3. Build Excel Workbook (${xlsxFilename}) with exact 'Template' sheet
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Template"

header_fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")

ws.append(HEADERS)
for col_idx in range(1, 22):
    cell = ws.cell(row=1, column=col_idx)
    cell.fill = header_fill
    cell.font = header_font
    cell.alignment = Alignment(horizontal="center", vertical="center")

for r in ROWS:
    ws.append(r)

xlsx_filename = "${xlsxFilename}"
wb.save(xlsx_filename)
print(f"Verified & created {xlsx_filename} ({len(ROWS)} rows, {len(unique_qids)} unique QIDs: {unique_qids[0]}..{unique_qids[-1]}) and {zip_filename} ({len(written_files)} diagrams).")

try:
    from google.colab import files
    files.download(xlsx_filename)
    files.download(zip_filename)
except ImportError:
    print("Files saved in current directory.")
`;
}
