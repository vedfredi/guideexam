import React from "react";
import katex from "katex";

interface QuestionFormatPreviewProps {
  text: string;
  options?: {
    A: string;
    B: string;
    C: string;
    D: string;
  };
  correctAns?: "A" | "B" | "C" | "D";
  explanation?: string;
}

function renderKatexSpan(
  expr: string,
  displayMode: boolean,
  key: string | number
): React.ReactNode {
  try {
    const html = katex.renderToString(expr.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      output: "html",
    });
    return (
      <span
        key={key}
        className={displayMode ? "block my-1 overflow-x-auto" : "inline-block align-baseline"}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  } catch {
    return (
      <code key={key} className="text-red-700 bg-red-50 px-1 rounded">
        {displayMode ? `$$${expr}$$` : `$${expr}$`}
      </code>
    );
  }
}

function renderPlainWithBold(text: string, keyPrefix: string): React.ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={`${keyPrefix}-b-${idx}`} className="font-bold text-slate-950">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={`${keyPrefix}-t-${idx}`}>{part}</React.Fragment>;
  });
}

function renderRichInline(line: string, keyPrefix = "ln"): React.ReactNode[] {
  // Split by $$...$$ or $...$ math segments first so LaTeX is rendered via KaTeX
  const tokens = String(line || "").split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+?\$)/g);
  const nodes: React.ReactNode[] = [];
  tokens.forEach((tok, idx) => {
    if (!tok) return;
    if (tok.startsWith("$$") && tok.endsWith("$$") && tok.length > 4) {
      nodes.push(renderKatexSpan(tok.slice(2, -2), true, `${keyPrefix}-dm-${idx}`));
    } else if (tok.startsWith("$") && tok.endsWith("$") && tok.length > 2) {
      nodes.push(renderKatexSpan(tok.slice(1, -1), false, `${keyPrefix}-im-${idx}`));
    } else {
      nodes.push(...renderPlainWithBold(tok, `${keyPrefix}-p-${idx}`));
    }
  });
  return nodes;
}

function isPipeRow(line: string): boolean {
  const t = line.trim();
  return t.startsWith("|") && t.endsWith("|") && t.split("|").length >= 4;
}

function isPipeDivider(line: string): boolean {
  const t = line.trim();
  return /^\|\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|$/.test(t);
}

function splitPipeCells(line: string): string[] {
  return line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

export function hasSpecialQuestionFormatting(text: string): boolean {
  if (!text) return false;
  return (
    text.includes("\n") ||
    /\*\*[^*]+\*\*/.test(text) ||
    /\|.*\|.*\|/.test(text) ||
    /\$[^$\n]+?\$/.test(text)
  );
}

export const QuestionFormatPreview: React.FC<QuestionFormatPreviewProps> = ({
  text,
  options,
  correctAns,
  explanation,
}) => {
  const lines = String(text || "")
    .replace(/\r\n?/g, "\n")
    .split("\n");

  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Detect Markdown table block: header pipe row + divider row + body rows
    if (
      isPipeRow(line) &&
      i + 1 < lines.length &&
      isPipeDivider(lines[i + 1])
    ) {
      const headers = splitPipeCells(line);
      const bodyRows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && isPipeRow(lines[j])) {
        bodyRows.push(splitPipeCells(lines[j]));
        j++;
      }

      blocks.push(
        <div
          key={`tbl-${i}`}
          className="my-1.5 overflow-x-auto rounded-md border border-slate-200 bg-white"
        >
          <table className="w-full text-left border-collapse text-[11px]">
            <thead>
              <tr className="bg-slate-100 text-slate-700 border-b border-slate-200">
                {headers.map((h, hIdx) => (
                  <th
                    key={hIdx}
                    className="py-1.5 px-2.5 font-semibold uppercase tracking-wide text-[10px]"
                  >
                    {renderRichInline(h, `th-${i}-${hIdx}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {bodyRows.map((cells, rIdx) => (
                <tr key={rIdx}>
                  {cells.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className="py-1.5 px-2.5 text-slate-800 align-top"
                    >
                      {renderRichInline(cell, `td-${i}-${rIdx}-${cIdx}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );

      i = j;
      continue;
    }

    const trimmed = line.trim();
    if (trimmed.length > 0) {
      blocks.push(
        <p key={`p-${i}`} className="text-xs leading-relaxed text-slate-800">
          {renderRichInline(trimmed, `p-${i}`)}
        </p>
      );
    }
    i++;
  }

  return (
    <div className="rounded-lg border border-indigo-200/80 bg-indigo-50/40 px-3 py-2.5 flex flex-col gap-2">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-indigo-700">
        Students See (LaTeX &amp; Format Preview)
      </div>
      <div className="flex flex-col gap-1">{blocks}</div>

      {options && (
        <div className="flex flex-col gap-1 pt-1">
          {(["A", "B", "C", "D"] as const).map((key) => {
            const isCorrect = correctAns === key;
            return (
              <div
                key={key}
                className={`px-2.5 py-1 rounded-md text-xs border ${
                  isCorrect
                    ? "bg-emerald-50 border-emerald-200 text-emerald-950 font-medium"
                    : "bg-white/80 border-slate-200/80 text-slate-800"
                }`}
              >
                <span className="font-semibold mr-1.5">({key})</span>
                {renderRichInline(options[key], `opt-${key}`)}
                {isCorrect && (
                  <span className="ml-1.5 text-emerald-700 font-bold">✓</span>
                )}
              </div>
            );
          })}
        </div>
      )}

      {explanation && explanation.trim() && (
        <div className="mt-0.5 rounded-md bg-white/90 border border-indigo-100 px-2.5 py-2 text-[11px] leading-relaxed text-slate-700">
          <span className="font-semibold uppercase tracking-wide text-[10px] text-indigo-600 mr-1.5">
            Explanation:
          </span>
          {explanation
            .replace(/\r\n?/g, "\n")
            .split("\n")
            .map((line, idx) => (
              <React.Fragment key={idx}>
                {idx > 0 && <br />}
                {renderRichInline(line, `exp-${idx}`)}
              </React.Fragment>
            ))}
        </div>
      )}
    </div>
  );
};
