import JSZip from "jszip";
import * as XLSX from "xlsx";
import {
  DiagramFormat,
  EXCEL_HEADERS,
  getCourseForTopic,
  getSubjectForTopic,
  isKnownCatalogTopic,
  QuestionRow,
} from "../data/physicsPresets";

export interface ValidationIssue {
  rowNumber: number;
  questionId: string;
  column: string;
  severity: "error" | "warning";
  message: string;
}

export function parseQuestionId(rawId: string): {
  prefix: string;
  num: number;
  pad: number;
} {
  const cleaned = (rawId || "Q001").trim();
  const match = cleaned.match(/^([A-Za-z]*)(\d+)$/);
  if (!match) {
    return { prefix: "Q", num: 1, pad: 3 };
  }
  return {
    prefix: match[1] || "Q",
    num: parseInt(match[2], 10) || 1,
    pad: Math.max(match[2].length, 3),
  };
}

export function formatQuestionId(
  prefix: string,
  num: number,
  pad: number
): string {
  return `${prefix}${String(num).padStart(pad, "0")}`;
}

/**
 * Dynamically re-sequences all unique Question_IDs starting from `startId` (+1 sequential)
 * and renames all linked diagram filenames (<Question_ID>.svg, <Question_ID>_A.svg, etc.)
 * in both the rows and the SVG dictionary.
 */
export function resequenceDataset(
  questions: QuestionRow[],
  svgs: Record<string, string>,
  startId: string
): { questions: QuestionRow[]; svgs: Record<string, string>; endId: string } {
  const { prefix, num: startNum, pad } = parseQuestionId(startId);

  // Assign sequential Question_IDs row-by-row.
  // Only pair a row with the previous row's ID when it is a genuine bilingual partner
  // (same original Question_ID AND different language, e.g. "en" followed by "hi").
  // Never collapse two separate "en" questions onto the same Question_ID!
  const oldToNewQid = new Map<string, string>();
  const rowNewIds: string[] = [];
  let counter = 0;

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    const prev = i > 0 ? questions[i - 1] : null;
    const isBilingualPartner =
      Boolean(prev) &&
      prev!.Question_ID === q.Question_ID &&
      prev!.Language !== q.Language;

    if (isBilingualPartner && rowNewIds.length > 0) {
      rowNewIds.push(rowNewIds[rowNewIds.length - 1]);
    } else {
      const assignedId = formatQuestionId(prefix, startNum + counter, pad);
      rowNewIds.push(assignedId);
      if (q.Question_ID && !oldToNewQid.has(q.Question_ID)) {
        oldToNewQid.set(q.Question_ID, assignedId);
      }
      counter++;
    }
  }

  const endId =
    counter > 0
      ? formatQuestionId(prefix, startNum + counter - 1, pad)
      : formatQuestionId(prefix, startNum, pad);

  const remapImageFilename = (
    filename: string,
    oldQid: string,
    newQid: string
  ): string => {
    if (!filename || !filename.trim()) return "";
    const trimmed = filename.trim();
    if (oldQid && trimmed.toUpperCase().startsWith(oldQid.toUpperCase())) {
      return newQid + trimmed.slice(oldQid.length);
    }
    return trimmed.replace(/^Q\d+/i, newQid);
  };

  const newSvgs: Record<string, string> = {};
  const renamedFileMap = new Map<string, string>();

  const newQuestions = questions.map((q, idx) => {
    const oldQid = q.Question_ID;
    const newQid = rowNewIds[idx] || oldQid;

    const mapField = (val: string) => {
      if (!val) return "";
      const newVal = remapImageFilename(val, oldQid, newQid);
      const oldSvgKey = val.replace(/\.(svg|png)$/i, ".svg");
      const newSvgKey = newVal.replace(/\.(svg|png)$/i, ".svg");
      if (!renamedFileMap.has(oldSvgKey)) {
        renamedFileMap.set(oldSvgKey, newSvgKey);
      }
      return newVal;
    };

    return {
      ...q,
      Question_ID: newQid,
      Image_File: mapField(q.Image_File),
      OptA_Image_File: mapField(q.OptA_Image_File),
      OptB_Image_File: mapField(q.OptB_Image_File),
      OptC_Image_File: mapField(q.OptC_Image_File),
      OptD_Image_File: mapField(q.OptD_Image_File),
      Explanation_Image_File: mapField(q.Explanation_Image_File),
    };
  });

  for (const [oldKey, xml] of Object.entries(svgs)) {
    const normalizedOld = oldKey.replace(/\.(svg|png)$/i, ".svg");
    const mappedNew = renamedFileMap.get(normalizedOld);
    if (mappedNew) {
      newSvgs[mappedNew] = xml;
    } else {
      // Check if key starts with any oldQid
      let matched = false;
      for (const [oldQid, newQid] of oldToNewQid.entries()) {
        if (normalizedOld.toUpperCase().startsWith(oldQid.toUpperCase())) {
          const targetKey = newQid + normalizedOld.slice(oldQid.length);
          newSvgs[targetKey] = xml;
          matched = true;
          break;
        }
      }
      if (!matched) {
        newSvgs[normalizedOld] = xml;
      }
    }
  }

  return { questions: newQuestions, svgs: newSvgs, endId };
}

export function getStartAndEndIds(
  questions: QuestionRow[],
  fallbackStartId = "Q001"
): { startId: string; endId: string; uniqueCount: number } {
  const uniqueIds: string[] = [];
  for (const q of questions) {
    if (q.Question_ID && !uniqueIds.includes(q.Question_ID)) {
      uniqueIds.push(q.Question_ID);
    }
  }
  if (uniqueIds.length === 0) {
    return { startId: fallbackStartId, endId: fallbackStartId, uniqueCount: 0 };
  }
  return {
    startId: uniqueIds[0],
    endId: uniqueIds[uniqueIds.length - 1],
    uniqueCount: uniqueIds.length,
  };
}

export function getNextSequentialId(lastId: string): string {
  const { prefix, num, pad } = parseQuestionId(lastId);
  return formatQuestionId(prefix, num + 1, pad);
}

export function buildBundleBaseName(
  topic: string,
  difficultyMode: string,
  startId: string,
  endId: string
): string {
  const safeTopic = topic.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  const safeDiff =
    difficultyMode === "Mixed 20/60/20"
      ? "Mixed"
      : difficultyMode.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "");
  return `${safeTopic}_${safeDiff}_${startId}-${endId}`;
}

export function buildWorkbookFilename(
  topic: string,
  difficultyMode: string,
  startId: string,
  endId: string
): string {
  return `${buildBundleBaseName(topic, difficultyMode, startId, endId)}.xlsx`;
}

export function buildZipFilename(
  topic: string,
  difficultyMode: string,
  startId: string,
  endId: string
): string {
  return `${buildBundleBaseName(topic, difficultyMode, startId, endId)}.zip`;
}

export function validateDataset(
  questions: QuestionRow[],
  svgs: Record<string, string>,
  diagramFormat: DiagramFormat,
  expectedStartId = "Q001",
  targetSetSize = 20,
  lockSetSize = false
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const uniqueQids: string[] = [];
  const availableSvgBaseNames = new Set(
    Object.keys(svgs).map((k) => k.replace(/\.(svg|png)$/i, ""))
  );

  questions.forEach((q, idx) => {
    const rowNum = idx + 2; // Row 1 is Header
    if (!uniqueQids.includes(q.Question_ID)) {
      uniqueQids.push(q.Question_ID);
    }

    if (!/^Q\d{3,}$/.test(q.Question_ID)) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID || `Row ${rowNum}`,
        column: "Question_ID",
        severity: "warning",
        message: `Question_ID '${q.Question_ID}' should use zero-padded format (e.g., Q001, Q021).`,
      });
    }

    const expectedCourse = getCourseForTopic(q.Topic);
    if (!q.Course || q.Course.trim().length < 2) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Course",
        severity: "error",
        message: `Course cannot be blank (expected '${expectedCourse}').`,
      });
    }

    const expectedSubject = getSubjectForTopic(q.Topic);
    if (!q.Subject || q.Subject.trim().length < 2) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Subject",
        severity: "error",
        message: `Subject cannot be blank (expected '${expectedSubject}' for topic '${q.Topic}').`,
      });
    }

    if (q.Sub_Subject !== "") {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Sub_Subject",
        severity: "error",
        message: `Sub_Subject must be left blank (never write 'None').`,
      });
    }

    if (!q.Topic || q.Topic.trim().length < 2) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Topic",
        severity: "error",
        message: `Topic cannot be blank.`,
      });
    } else if (!isKnownCatalogTopic(q.Topic)) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Topic",
        severity: "warning",
        message: `Topic '${q.Topic}' is a custom chapter not yet listed in the Course Catalog.`,
      });
    }

    if (!["Easy", "Medium", "Hard"].includes(q.Difficulty)) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Difficulty",
        severity: "error",
        message: `Difficulty '${q.Difficulty}' must be Easy, Medium, or Hard.`,
      });
    }

    if (!["A", "B", "C", "D"].includes(q.Correct_Ans)) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Correct_Ans",
        severity: "error",
        message: `Correct_Ans '${q.Correct_Ans}' must be single uppercase A, B, C, or D.`,
      });
    }

    const textFields: Array<{ key: keyof QuestionRow; maxLen: number }> = [
      { key: "Question", maxLen: 2500 },
      { key: "Option_A", maxLen: 200 },
      { key: "Option_B", maxLen: 200 },
      { key: "Option_C", maxLen: 200 },
      { key: "Option_D", maxLen: 200 },
      { key: "Explanation", maxLen: 2000 },
    ];

    for (const tf of textFields) {
      const val = String(q[tf.key] || "");
      if (val.toLowerCase().includes("<svg")) {
        issues.push({
          rowNumber: rowNum,
          questionId: q.Question_ID,
          column: tf.key,
          severity: "error",
          message: `Raw <svg> tag detected in ${tf.key}. Causes MySQL 'Data too long' truncation error. Link via *_Image_File column instead.`,
        });
      } else if (val.length > tf.maxLen) {
        issues.push({
          rowNumber: rowNum,
          questionId: q.Question_ID,
          column: tf.key,
          severity: "error",
          message: `${tf.key} length (${val.length} chars) exceeds safe VARCHAR limit (${tf.maxLen}).`,
        });
      }
    }

    // Special question format checks (Assertion/Reason, Statement I/II, Match List-I/List-II)
    const qText = String(q.Question || "").replace(/\r\n?/g, "\n");
    const qLines = qText.split("\n");
    if (
      qLines.some(
        (line) =>
          /Assertion\s*(?:\(\s*A\s*\))?\s*:/i.test(line) &&
          /Reason\s*(?:\(\s*R\s*\))?\s*:/i.test(line)
      )
    ) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Question",
        severity: "warning",
        message: `Put "Assertion (A):" and "Reason (R):" on separate lines inside the Question cell.`,
      });
    }
    if (
      qLines.some(
        (line) =>
          /Statement[\s\-]*(?:I(?!I)|1)\s*:/i.test(line) &&
          /Statement[\s\-]*(?:II|2)\s*:/i.test(line)
      )
    ) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Question",
        severity: "warning",
        message: `Put "Statement I:" and "Statement II:" on separate lines inside the Question cell.`,
      });
    }
    const hasPipeTable = qLines.some((line) =>
      /^\|\s*(?:List[\s\-]*I|Column[\s\-]*I)\s*\|\s*(?:List[\s\-]*II|Column[\s\-]*II)\s*\|$/i.test(
        line.trim()
      )
    );
    const hasPipeDivider = qLines.some((line) =>
      /^\|\s*:?-{2,}:?\s*\|\s*:?-{2,}:?\s*\|$/.test(line.trim())
    );
    if (hasPipeTable && !hasPipeDivider) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Question",
        severity: "warning",
        message: `Match-the-following table is missing the mandatory "|---|---|" separator line below "| List-I | List-II |".`,
      });
    } else if (
      !hasPipeTable &&
      /\bColumn[\s\-]*I\b/i.test(qText) &&
      /\bColumn[\s\-]*II\b/i.test(qText)
    ) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Question",
        severity: "warning",
        message: `Format Match-the-following as one Markdown table ("| List-I | List-II |" + "|---|---|"), not two separate Column I / Column II lists.`,
      });
    }

    // LaTeX format checks across Question, Option_A..Option_D, and Explanation
    const latexCheckFields: Array<keyof QuestionRow> = [
      "Question",
      "Option_A",
      "Option_B",
      "Option_C",
      "Option_D",
      "Explanation",
    ];
    for (const lf of latexCheckFields) {
      const val = String(q[lf] || "");
      if (!val) continue;
      // Count unescaped $ signs (stripping $$ display pairs first)
      const withoutDouble = val.replace(/\$\$/g, "");
      const unescapedSingleDollars = (withoutDouble.match(/(?<!\\)\$/g) || [])
        .length;
      if (unescapedSingleDollars % 2 !== 0) {
        issues.push({
          rowNumber: rowNum,
          questionId: q.Question_ID,
          column: lf,
          severity: "warning",
          message: `Unbalanced '$' LaTeX delimiter in ${lf}. Ensure every equation is wrapped in matching $...$.`,
        });
      } else {
        // Strip valid $...$ / $$...$$ blocks and check if raw LaTeX commands remain outside math mode
        const outsideMath = val
          .replace(/\$\$[\s\S]*?\$\$/g, " ")
          .replace(/\$[^$\n]+?\$/g, " ");
        if (
          /\\(?:frac|sqrt|binom|sum|prod|int|left|right|ge|le|neq|cdot|times)\b/.test(
            outsideMath
          ) ||
          /[A-Za-z0-9)\]}]\^\{[^}]+\}|[A-Za-z0-9)\]}]_\{[^}]+\}/.test(
            outsideMath
          )
        ) {
          issues.push({
            rowNumber: rowNum,
            questionId: q.Question_ID,
            column: lf,
            severity: "warning",
            message: `Unwrapped LaTeX expression detected outside $...$ in ${lf}. Wrap math equations inside $...$.`,
          });
        }
      }
    }

    // Flag rough-draft / scratchpad text leaked into Explanation
    const expText = String(q.Explanation || "");
    if (
      /\b(?:wait[\s,.…]|recalculating|re-?check\b|calculation error|let me check|let's check|based on specific context|oops\b|correction:)/i.test(
        expText
      )
    ) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Explanation",
        severity: "warning",
        message: `Explanation contains rough working / scratchpad wording. Keep only the clean final step-by-step solution.`,
      });
    }

    // Surface independent answer-key / source-option audit alerts
    if (q.auditWarning && q.auditWarning.trim()) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Correct_Ans",
        severity: "warning",
        message: q.auditWarning.trim(),
      });
    }

    // Non-destructive topic sanity warning: Experiment-apparatus questions under "Physics and Measurement"
    if (
      q.Topic === "Physics and Measurement" &&
      /\b(?:resonance\s+tube|travelling\s+microscope|traveling\s+microscope|searle'?s|meter\s+bridge|metre\s+bridge|post\s+office\s+box|potentiometer|u[\s\-–—]+v\s+(?:curve|graph|method)|sonometer|optical\s+bench|end\s+correction|tuning\s+fork)\b/i.test(
        qText
      )
    ) {
      issues.push({
        rowNumber: rowNum,
        questionId: q.Question_ID,
        column: "Topic",
        severity: "warning",
        message: `Experiment-based apparatus question detected under 'Physics and Measurement' — verify whether it belongs under 'Experimental Skills' instead.`,
      });
    }

    const imgFields: Array<keyof QuestionRow> = [
      "Image_File",
      "OptA_Image_File",
      "OptB_Image_File",
      "OptC_Image_File",
      "OptD_Image_File",
      "Explanation_Image_File",
    ];

    for (const imgField of imgFields) {
      const rawName = String(q[imgField] || "").trim();
      if (rawName) {
        const base = rawName.replace(/\.(svg|png)$/i, "");
        if (!availableSvgBaseNames.has(base)) {
          issues.push({
            rowNumber: rowNum,
            questionId: q.Question_ID,
            column: imgField,
            severity: "error",
            message: `Referenced diagram '${base}.${diagramFormat}' is missing from images.zip bundle.`,
          });
        }
      }
    }
  });

  // Verify sequential Question_IDs starting from expectedStartId
  if (uniqueQids.length > 0 && expectedStartId.trim()) {
    const { prefix, num: startNum, pad } = parseQuestionId(expectedStartId);
    uniqueQids.forEach((qid, idx) => {
      const expectedQid = formatQuestionId(prefix, startNum + idx, pad);
      if (qid !== expectedQid) {
        issues.push({
          rowNumber: idx + 2,
          questionId: qid,
          column: "Question_ID",
          severity: "warning",
          message: `Expected sequential ID '${expectedQid}' (starting from '${expectedStartId}'), found '${qid}'. Click 'Apply Start ID' to re-sequence.`,
        });
      }
    });
  }

  if (uniqueQids.length > targetSetSize) {
    issues.push({
      rowNumber: 1,
      questionId: "SET_CAP",
      column: "Question_ID",
      severity: "error",
      message: `Set contains ${uniqueQids.length} unique Question_IDs, exceeding Admin Target Set Size (${targetSetSize} questions).`,
    });
  } else if (lockSetSize && uniqueQids.length < targetSetSize) {
    const remaining = targetSetSize - uniqueQids.length;
    issues.push({
      rowNumber: 1,
      questionId: "SET_LOCK",
      column: "Question_ID",
      severity: "warning",
      message: `Admin Target Set Size is locked at ${targetSetSize} questions (${uniqueQids.length}/${targetSetSize} collected). Upload image/PDF for the remaining ${remaining} question(s) to finalize the ${targetSetSize}-question set.`,
    });
  }

  return issues;
}

export function formatFilenameForMode(
  filename: string,
  diagramFormat: DiagramFormat
): string {
  if (!filename || !filename.trim()) return "";
  const base = filename.trim().replace(/\.(svg|png)$/i, "");
  return `${base}.${diagramFormat}`;
}

function preserveMultilineCell(raw: string): string {
  return String(raw || "")
    .replace(/\r\n?/g, "\n")
    .replace(/\t+/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \u00A0]+$/g, ""))
    .join("\n")
    .trim();
}

export function buildRowsForExport(
  questions: QuestionRow[],
  diagramFormat: DiagramFormat
): string[][] {
  return questions.map((q) => [
    q.Question_ID,
    q.Course,
    q.Subject,
    q.Sub_Subject,
    q.Topic,
    q.Difficulty,
    q.Language,
    preserveMultilineCell(q.Question),
    q.Option_A.replace(/[\r\n\t]+/g, " ").trim(),
    q.Option_B.replace(/[\r\n\t]+/g, " ").trim(),
    q.Option_C.replace(/[\r\n\t]+/g, " ").trim(),
    q.Option_D.replace(/[\r\n\t]+/g, " ").trim(),
    q.Correct_Ans,
    preserveMultilineCell(q.Explanation),
    formatFilenameForMode(q.Image_File, diagramFormat),
    formatFilenameForMode(q.OptA_Image_File, diagramFormat),
    formatFilenameForMode(q.OptB_Image_File, diagramFormat),
    formatFilenameForMode(q.OptC_Image_File, diagramFormat),
    formatFilenameForMode(q.OptD_Image_File, diagramFormat),
    formatFilenameForMode(q.Explanation_Image_File, diagramFormat),
    q.Also_Link_Courses.replace(/[\r\n\t]+/g, " ").trim(),
  ]);
}

function escapeTsvCell(val: string): string {
  if (/[\n\r\t"]/.test(val)) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

export function buildTsvString(
  questions: QuestionRow[],
  diagramFormat: DiagramFormat,
  includeHeader = true
): string {
  const rows = buildRowsForExport(questions, diagramFormat);
  const lines = rows.map((r) => r.map(escapeTsvCell).join("\t"));
  if (includeHeader) {
    return [EXCEL_HEADERS.join("\t"), ...lines].join("\n");
  }
  return lines.join("\n");
}

export function downloadExcelWorkbook(
  questions: QuestionRow[],
  topic: string,
  difficultyMode: string,
  diagramFormat: DiagramFormat,
  fallbackStartId = "Q001"
): string {
  const aoa: string[][] = [
    [...EXCEL_HEADERS],
    ...buildRowsForExport(questions, diagramFormat),
  ];

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = [
    { wch: 12 }, // Question_ID
    { wch: 12 }, // Course
    { wch: 10 }, // Subject
    { wch: 12 }, // Sub_Subject
    { wch: 28 }, // Topic
    { wch: 12 }, // Difficulty
    { wch: 10 }, // Language
    { wch: 55 }, // Question
    { wch: 24 }, // Option_A
    { wch: 24 }, // Option_B
    { wch: 24 }, // Option_C
    { wch: 24 }, // Option_D
    { wch: 12 }, // Correct_Ans
    { wch: 55 }, // Explanation
    { wch: 16 }, // Image_File
    { wch: 16 }, // OptA_Image_File
    { wch: 16 }, // OptB_Image_File
    { wch: 16 }, // OptC_Image_File
    { wch: 16 }, // OptD_Image_File
    { wch: 20 }, // Explanation_Image_File
    { wch: 18 }, // Also_Link_Courses
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Template");

  const { startId, endId } = getStartAndEndIds(questions, fallbackStartId);
  const filename = buildWorkbookFilename(
    topic,
    difficultyMode,
    startId,
    endId
  );
  XLSX.writeFile(wb, filename);
  return filename;
}

async function svgToPngBlob(svgXml: string, scale = 2): Promise<Blob> {
  const safeSvgXml = sanitizeSvgXml(svgXml) || svgXml;
  return new Promise((resolve, reject) => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(safeSvgXml, "image/svg+xml");
    const svgEl = doc.documentElement;
    let width = parseFloat(svgEl.getAttribute("width") || "400");
    let height = parseFloat(svgEl.getAttribute("height") || "240");
    const viewBox = svgEl.getAttribute("viewBox");
    if ((!width || !height) && viewBox) {
      const parts = viewBox.split(/[\s,]+/).map(Number);
      if (parts.length === 4) {
        width = parts[2];
        height = parts[3];
      }
    }

    const svgBlob = new Blob([safeSvgXml], {
      type: "image/svg+xml;charset=utf-8",
    });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        URL.revokeObjectURL(url);
        reject(new Error("Canvas 2D context unavailable"));
        return;
      }
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("PNG conversion failed"));
      }, "image/png");
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

export async function downloadImagesZip(
  svgs: Record<string, string>,
  diagramFormat: DiagramFormat,
  zipFilename = "images.zip"
): Promise<void> {
  const zip = new JSZip();
  const entries = Object.entries(svgs);

  for (const [rawName, svgXml] of entries) {
    const base = rawName.replace(/\.(svg|png)$/i, "");
    if (diagramFormat === "png") {
      const pngBlob = await svgToPngBlob(svgXml, 2);
      zip.file(`${base}.png`, pngBlob);
    } else {
      zip.file(`${base}.svg`, svgXml);
    }
  }

  const content = await zip.generateAsync({ type: "blob" });
  const url = URL.createObjectURL(content);
  const a = document.createElement("a");
  a.href = url;
  a.download = zipFilename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Strips script tags, foreignObject, event handlers, and unsafe URLs from SVG markup
 * before rendering inside the browser preview.
 */
export function sanitizeSvgXml(rawSvg: string): string {
  if (!rawSvg || typeof rawSvg !== "string") return "";
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(rawSvg, "image/svg+xml");
    const root = doc.documentElement;
    if (!root || root.nodeName.toLowerCase() !== "svg") {
      return "";
    }
    const blockedTags = new Set([
      "script",
      "foreignobject",
      "iframe",
      "object",
      "embed",
      "audio",
      "video",
      "link",
      "meta",
      "animate",
      "set",
      "feimage",
    ]);
    const walk = (el: Element) => {
      const children = Array.from(el.children);
      for (const child of children) {
        if (blockedTags.has(child.tagName.toLowerCase())) {
          child.remove();
        } else {
          walk(child);
        }
      }
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim().toLowerCase();
        if (name.startsWith("on")) {
          el.removeAttribute(attr.name);
        } else if (
          (name === "href" || name === "xlink:href" || name === "src") &&
          !val.startsWith("#")
        ) {
          el.removeAttribute(attr.name);
        } else if (
          name === "style" &&
          (val.includes("url(") ||
            val.includes("javascript:") ||
            val.includes("expression("))
        ) {
          el.removeAttribute(attr.name);
        }
      }
    };
    walk(root);
    return new XMLSerializer().serializeToString(root);
  } catch {
    return "";
  }
}

export function buildExcelWorkbookBase64(
  questions: QuestionRow[],
  topic: string,
  difficultyMode: string,
  diagramFormat: DiagramFormat,
  fallbackStartId = "Q001"
): { filename: string; base64: string } {
  const aoa: string[][] = [
    [...EXCEL_HEADERS],
    ...buildRowsForExport(questions, diagramFormat),
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Template");

  const { startId, endId } = getStartAndEndIds(questions, fallbackStartId);
  const filename = buildWorkbookFilename(
    topic,
    difficultyMode,
    startId,
    endId
  );
  const base64 = XLSX.write(wb, { type: "base64", bookType: "xlsx" });
  return { filename, base64 };
}

export async function buildImagesZipBase64(
  svgs: Record<string, string>,
  diagramFormat: DiagramFormat
): Promise<string> {
  const zip = new JSZip();
  for (const [rawName, svgXml] of Object.entries(svgs)) {
    const base = rawName.replace(/\.(svg|png)$/i, "");
    if (diagramFormat === "png") {
      const pngBlob = await svgToPngBlob(svgXml, 2);
      zip.file(`${base}.png`, pngBlob);
    } else {
      zip.file(`${base}.svg`, svgXml);
    }
  }
  return zip.generateAsync({ type: "base64" });
}

