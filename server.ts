import crypto from "crypto";
import dotenv from "dotenv";
import express from "express";
import fs from "fs";
import JSZip from "jszip";
import path from "path";
import { fileURLToPath } from "url";
import * as XLSX from "xlsx";
import {
  GenerateContentParameters,
  GenerateContentResponse,
  GoogleGenAI,
  ThinkingLevel,
  Type,
} from "@google/genai";
import {
  APPROVED_TOPICS,
  ApprovedTopic,
  DifficultyLevel,
  DifficultyMode,
  EXCEL_HEADERS,
  QuestionRow,
} from "./src/data/physicsPresets";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

type AiProviderChoice = "auto" | "gemini" | "openai";

const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/gif",
]);

const MAX_TELEGRAM_INBOX_ITEMS = 25;
const MAX_TELEGRAM_FILE_BYTES = 20 * 1024 * 1024; // 20 MB

interface TelegramExtractedBundle {
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  startId: string;
  endId: string;
  baseName: string;
  xlsxFilename: string;
  zipFilename: string;
  questions: QuestionRow[];
  svgs: Record<string, string>;
  usedProvider: string;
}

interface TelegramInboxItem {
  id: string;
  updateId: number;
  chatId: string;
  senderName: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  caption: string;
  textContent: string;
  receivedAt: string;
  base64?: string;
  autoReplyStatus?: "pending" | "accumulating" | "completed" | "failed";
  autoReplySummary?: string;
  extractedBundle?: TelegramExtractedBundle;
}

interface ChatTargetConfig {
  topic: ApprovedTopic;
  topicPinnedByUser: boolean;
  difficultyMode: DifficultyMode;
  startId: string;
  languageMode: "en" | "en+hi";
}

interface TeamMemberEntry {
  chatId: string;
  label: string;
  addedAt: string;
  source: "env" | "studio";
}

interface AdminSetRules {
  targetSetSize: number; // default 20, Admin can change to 30, 25, 50, etc.
  lockSetSize: boolean; // default true: accumulate partial uploads until targetSetSize is reached
  nextGlobalStartId: string; // continuous non-repeating sequence pointer (Q001 -> Q021 -> Q041...)
}

interface ActiveSetAccumulator {
  chatId: string;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  languageMode: "en" | "en+hi";
  setStartId: string;
  questions: QuestionRow[];
  svgs: Record<string, string>;
  uploadCount: number;
  updatedAt: string;
  usedProvider: string;
}

interface GeneratedArchiveBundle {
  id: string;
  baseName: string;
  xlsxFilename: string;
  zipFilename: string;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  startId: string;
  endId: string;
  uniqueQuestionCount: number;
  svgCount: number;
  questions: QuestionRow[];
  svgs: Record<string, string>;
  xlsxBase64: string;
  zipBase64: string;
  createdAt: string;
  source: "telegram" | "studio";
  chatId?: string;
  senderName?: string;
}

const ARCHIVES_DISK_PATH = path.resolve(__dirname, ".generated_archives.json");
const MAX_GENERATED_ARCHIVES = 50;

// In-memory bounded Telegram inbox, Admin Set Rules, Accumulators & Generated Archives
const telegramInbox: TelegramInboxItem[] = [];
const chatConfigs = new Map<string, ChatTargetConfig>();
const chatAccumulators = new Map<string, ActiveSetAccumulator>();
const generatedArchives: GeneratedArchiveBundle[] = [];
const processedUpdateIds = new Set<number>();
const runtimeAllowedTeam = new Map<string, TeamMemberEntry>();

const adminSetRules: AdminSetRules = {
  targetSetSize: 20,
  lockSetSize: true,
  nextGlobalStartId: "Q001",
};

function loadArchivesFromDisk(): void {
  try {
    if (fs.existsSync(ARCHIVES_DISK_PATH)) {
      const raw = fs.readFileSync(ARCHIVES_DISK_PATH, "utf8");
      const parsed = JSON.parse(raw) as {
        adminSetRules?: Partial<AdminSetRules>;
        archives?: GeneratedArchiveBundle[];
      };
      if (parsed.adminSetRules) {
        if (
          typeof parsed.adminSetRules.targetSetSize === "number" &&
          parsed.adminSetRules.targetSetSize >= 1 &&
          parsed.adminSetRules.targetSetSize <= 200
        ) {
          adminSetRules.targetSetSize = parsed.adminSetRules.targetSetSize;
        }
        if (typeof parsed.adminSetRules.lockSetSize === "boolean") {
          adminSetRules.lockSetSize = parsed.adminSetRules.lockSetSize;
        }
        if (
          typeof parsed.adminSetRules.nextGlobalStartId === "string" &&
          parsed.adminSetRules.nextGlobalStartId.trim()
        ) {
          adminSetRules.nextGlobalStartId =
            parsed.adminSetRules.nextGlobalStartId.trim();
        }
      }
      if (Array.isArray(parsed.archives)) {
        generatedArchives.splice(
          0,
          generatedArchives.length,
          ...parsed.archives.slice(0, MAX_GENERATED_ARCHIVES)
        );
      }
    }
  } catch {
    // non-fatal disk cache read error
  }
}

function saveArchivesToDisk(): void {
  try {
    fs.writeFileSync(
      ARCHIVES_DISK_PATH,
      JSON.stringify(
        {
          adminSetRules,
          archives: generatedArchives.slice(0, MAX_GENERATED_ARCHIVES),
        },
        null,
        2
      ),
      "utf8"
    );
  } catch {
    // non-fatal disk cache write error
  }
}

loadArchivesFromDisk();

let teamRestrictEnabled = Boolean(
  process.env.TELEGRAM_ALLOWED_CHAT_IDS?.trim()
);
let lastTelegramUpdateId = 0;
let isPollingInProgress = false;
let webhookClearedForPolling = false;
let lastPollAt: string | null = null;

// Seed initial team allowlist from TELEGRAM_ALLOWED_CHAT_IDS if set
const initialEnvIds = (process.env.TELEGRAM_ALLOWED_CHAT_IDS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
for (const cid of initialEnvIds) {
  runtimeAllowedTeam.set(cid, {
    chatId: cid,
    label: "Configured via Secrets",
    addedAt: new Date().toISOString(),
    source: "env",
  });
}

const runtimeWebhookSecret =
  process.env.TELEGRAM_WEBHOOK_SECRET?.trim() ||
  crypto.randomBytes(24).toString("hex");

function getChatConfig(chatId: string): ChatTargetConfig {
  const existing = chatConfigs.get(chatId);
  if (existing) return existing;
  const defaults: ChatTargetConfig = {
    topic: "Kinematics",
    topicPinnedByUser: false,
    difficultyMode: "Easy",
    startId: adminSetRules.nextGlobalStartId,
    languageMode: "en",
  };
  chatConfigs.set(chatId, defaults);
  return defaults;
}

function matchApprovedTopicFuzzy(input: string): ApprovedTopic | undefined {
  const lower = input.trim().toLowerCase();
  if (!lower) return undefined;
  const exactOrSub = APPROVED_TOPICS.find(
    (t) => t.toLowerCase() === lower || t.toLowerCase().includes(lower)
  );
  if (exactOrSub) return exactOrSub;
  if (
    lower.includes("kinatic") ||
    lower.includes("kinemat") ||
    lower.includes("displacement") ||
    lower.includes("motion in")
  ) {
    return "Kinematics";
  }
  if (lower.includes("measurement") || lower.includes("unit")) {
    return "Physics and Measurement";
  }
  if (lower.includes("newton") || lower.includes("friction")) {
    return "Laws of Motion";
  }
  if (lower.includes("work") || lower.includes("energy") || lower.includes("power")) {
    return "Work, Energy and Power";
  }
  if (lower.includes("rotation") || lower.includes("moment of inertia")) {
    return "Rotational Motion";
  }
  if (lower.includes("electrostat") || lower.includes("capacit")) {
    return "Electrostatics";
  }
  if (lower.includes("alternating") || lower.includes("emi") || lower.includes("induction")) {
    return "Electromagnetic Induction and Alternating Currents";
  }
  if (lower.includes("semiconductor") || lower.includes("diode") || lower.includes("electronic")) {
    return "Electronic Devices";
  }
  return undefined;
}

function parseCaptionHintsServer(
  rawText: string,
  fallback: ChatTargetConfig
): { config: ChatTargetConfig; explicitTopicInCaption: boolean } {
  const next: ChatTargetConfig = { ...fallback };
  let explicitTopicInCaption = false;
  if (!rawText || !rawText.trim()) {
    return { config: next, explicitTopicInCaption: false };
  }

  const parts = rawText
    .split(/[|,\n]/)
    .map((p) => p.trim())
    .filter(Boolean);

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === "auto") {
      next.topicPinnedByUser = false;
      continue;
    }
    const matchedTopic = matchApprovedTopicFuzzy(part);
    if (matchedTopic) {
      next.topic = matchedTopic;
      next.topicPinnedByUser = true;
      explicitTopicInCaption = true;
      continue;
    }
    if (lower === "easy") next.difficultyMode = "Easy";
    else if (lower === "medium") next.difficultyMode = "Medium";
    else if (lower === "hard") next.difficultyMode = "Hard";
    else if (lower.includes("mixed")) next.difficultyMode = "Mixed 20/60/20";
    else if (lower === "en+hi" || lower === "bilingual" || lower === "hindi") {
      next.languageMode = "en+hi";
    } else if (/^[A-Za-z]\d{2,4}$/.test(part)) {
      next.startId = part.toUpperCase();
    }
  }
  return { config: next, explicitTopicInCaption };
}

function hasGeminiKey(): boolean {
  const k = process.env.GEMINI_API_KEY?.trim();
  return Boolean(k && k !== "MY_GEMINI_API_KEY");
}

function hasOpenAiKey(): boolean {
  const k = process.env.OPENAI_API_KEY?.trim();
  return Boolean(k && k !== "MY_OPENAI_API_KEY");
}

function hasTelegramToken(): boolean {
  const t = process.env.TELEGRAM_BOT_TOKEN?.trim();
  return Boolean(t && t !== "MY_TELEGRAM_BOT_TOKEN");
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new Error(
      "GEMINI_API_KEY is not configured. Configure it in Settings > Secrets."
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build",
      },
    },
  });
}

function isTransientDemandError(err: unknown): boolean {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
      ? err
      : JSON.stringify(err);
  const upper = raw.toUpperCase();
  return (
    upper.includes("503") ||
    upper.includes("UNAVAILABLE") ||
    upper.includes("HIGH DEMAND") ||
    upper.includes("OVERLOADED") ||
    upper.includes("502") ||
    upper.includes("504") ||
    upper.includes("INTERNAL") ||
    upper.includes("429")
  );
}

function formatCleanApiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const redacted = raw.replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot<REDACTED>");
  try {
    const jsonMatch = redacted.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed?.error?.message) {
        return `${parsed.error.message} (HTTP ${
          parsed.error.code || parsed.error.status || 503
        })`;
      }
    }
  } catch {
    // ignore JSON parse error
  }
  return redacted;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateContentWithRetry(
  ai: GoogleGenAI,
  params: Omit<GenerateContentParameters, "model">
): Promise<GenerateContentResponse> {
  const attempts: Array<{ model: string; useLowThinking: boolean }> = [
    { model: "gemini-4-hydrogen", useLowThinking: true },
    { model: "gemini-3.1-flash-lite", useLowThinking: false },
    { model: "gemini-4-hydrogen", useLowThinking: false },
    { model: "gemini-3.1-flash-lite", useLowThinking: false },
  ];

  let lastError: unknown = null;

  for (let i = 0; i < attempts.length; i++) {
    const { model, useLowThinking } = attempts[i];
    try {
      const config = {
        ...params.config,
        ...(useLowThinking
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
      };
      return await ai.models.generateContent({
        ...params,
        model,
        config,
      });
    } catch (err: unknown) {
      lastError = err;
      if (!isTransientDemandError(err) || i === attempts.length - 1) {
        throw err;
      }
      const delayMs = 900 * Math.pow(1.6, i);
      await sleep(delayMs);
    }
  }

  throw lastError;
}

async function callOpenAiExtract(args: {
  systemInstruction: string;
  userPrompt: string;
  files: Array<{ base64: string; mimeType: string; name?: string }>;
}): Promise<Record<string, unknown>> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey || apiKey === "MY_OPENAI_API_KEY") {
    throw new Error(
      "OPENAI_API_KEY is not configured. Add OPENAI_API_KEY in Settings > Secrets."
    );
  }

  const userContent: Array<Record<string, unknown>> = [
    {
      type: "text",
      text: `${args.userPrompt}\n\nReturn strictly a JSON object matching {"questions": [...], "svgs": [{"filename": "...", "svgXml": "..."}]}. Each question object MUST contain Question_ID, Difficulty, Language, Question, Option_A, Option_B, Option_C, Option_D, Correct_Ans, Explanation, Image_File, OptA_Image_File, OptB_Image_File, OptC_Image_File, OptD_Image_File, Explanation_Image_File, sourceRef, formulaNote.`,
    },
  ];

  for (const f of args.files) {
    if (!f.base64 || !f.mimeType) continue;
    if (f.mimeType === "application/pdf") {
      userContent.push({
        type: "file",
        file: {
          filename: f.name || "questions.pdf",
          file_data: `data:application/pdf;base64,${f.base64}`,
        },
      });
    } else if (f.mimeType.startsWith("image/")) {
      userContent.push({
        type: "image_url",
        image_url: {
          url: `data:${f.mimeType};base64,${f.base64}`,
          detail: "high",
        },
      });
    }
  }

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "gpt-4o",
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: args.systemInstruction },
        { role: "user", content: userContent },
      ],
    }),
  });

  const data = (await response.json()) as {
    error?: { message?: string };
    choices?: Array<{ message?: { content?: string } }>;
  };

  if (!response.ok) {
    throw new Error(
      data?.error?.message || `OpenAI API error (HTTP ${response.status})`
    );
  }

  const content = data.choices?.[0]?.message?.content?.trim() || "{}";
  return JSON.parse(content);
}

async function callOpenAiGenerateSvg(args: {
  filename: string;
  prompt: string;
  questionContext?: string;
}): Promise<{ svgXml: string }> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey || apiKey === "MY_OPENAI_API_KEY") {
    throw new Error(
      "OPENAI_API_KEY is not configured. Add OPENAI_API_KEY in Settings > Secrets."
    );
  }

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: "gpt-4o",
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            'You are a technical physics SVG illustrator. Return strictly JSON: {"svgXml": "<svg ...>...</svg>"} with valid standalone SVG XML, soft card gradient backdrop, accurate physics symbols, and zero overlapping text.',
        },
        {
          role: "user",
          content: `Generate a publication-grade standalone SVG diagram for "${
            args.filename
          }". Physics Context: ${
            args.questionContext || "JEE Main Physics"
          }. Diagram Instructions: ${args.prompt}`,
        },
      ],
    }),
  });

  const data = (await response.json()) as {
    error?: { message?: string };
    choices?: Array<{ message?: { content?: string } }>;
  };

  if (!response.ok) {
    throw new Error(
      data?.error?.message || `OpenAI API error (HTTP ${response.status})`
    );
  }

  const content = data.choices?.[0]?.message?.content?.trim() || "{}";
  return JSON.parse(content) as { svgXml: string };
}

function parseStartId(startId: string): {
  prefix: string;
  num: number;
  pad: number;
} {
  const match = startId.trim().match(/^([A-Za-z]*)(\d+)$/);
  if (!match) {
    return { prefix: "Q", num: 1, pad: 3 };
  }
  return {
    prefix: match[1] || "Q",
    num: parseInt(match[2], 10) || 1,
    pad: Math.max(match[2].length, 3),
  };
}

function formatSeqId(prefix: string, num: number, pad: number): string {
  return `${prefix}${String(num).padStart(pad, "0")}`;
}

async function runUniversalPhysicsExtraction(args: {
  files: Array<{ base64: string; mimeType: string; name?: string }>;
  rawText?: string;
  topic: string;
  autoDetectTopic?: boolean;
  difficultyMode: string;
  languageMode: "en" | "en+hi";
  startId: string;
  provider: AiProviderChoice;
}): Promise<{
  detectedTopic?: ApprovedTopic;
  questions: Array<Partial<QuestionRow>>;
  svgs: Array<{ filename: string; svgXml: string }>;
  usedProvider: "gemini" | "openai";
}> {
  const parsedStart = parseStartId(args.startId);
  const firstId = formatSeqId(
    parsedStart.prefix,
    parsedStart.num,
    parsedStart.pad
  );
  const secondId = formatSeqId(
    parsedStart.prefix,
    parsedStart.num + 1,
    parsedStart.pad
  );
  const maxCap = Math.max(adminSetRules.targetSetSize, 30);
  const maxEndId = formatSeqId(
    parsedStart.prefix,
    parsedStart.num + maxCap - 1,
    parsedStart.pad
  );

  const isBilingual = args.languageMode === "en+hi";
  const approvedTopicsListStr = APPROVED_TOPICS.map(
    (t, i) => `${i + 1}. "${t}"`
  ).join(", ");

  const topicInstruction = args.autoDetectTopic
    ? `Automatically classify the physics questions into the single best-matching topic from this exact 20-topic JEE Main list: [${approvedTopicsListStr}]. Set top-level "detectedTopic" and every row's "Topic" to that exact string.`
    : `Strictly use "${args.topic}" (or set top-level "detectedTopic" to "${args.topic}").`;

  const systemInstruction = `You are an expert JEE Main Physics content engineer, technical SVG illustrator, and Python automation developer.
Convert the uploaded Physics MCQ document(s) or text into verified rows strictly adhering to the 21-column JEE Main Physics template:
1. TAXONOMY:
   - Course: always "JEE Main"
   - Subject: always "Physics"
   - Sub_Subject: always "" (empty string — NEVER write "None")
   - Topic: ${topicInstruction}
2. DYNAMIC QUESTION_ID SEQUENCING & CAP:
   - Start numbering strictly from "${firstId}" and increment sequentially by +1 (${firstId}, ${secondId}, ..., up to ${maxEndId}).
   - Extract EVERY Physics MCQ visible in the uploaded image/PDF in order.
3. LANGUAGE MODE (${isBilingual ? "Bilingual en + hi" : "en ONLY"}):
   - ${
     isBilingual
       ? `Output TWO consecutive rows for EVERY question sharing the EXACT same Question_ID: first row with Language = "en" (English), second row with Language = "hi" (accurate JEE Main Hindi translation with clean Unicode math). Both rows share the exact same Image_File / Opt*_Image_File filenames.`
       : `Output ONE row per question with Language = "en".`
   }
4. DIFFICULTY RULES:
   - Difficulty must be strictly "Easy", "Medium", or "Hard".
   - Target Difficulty Mode is "${args.difficultyMode}". If "Easy", "Medium", or "Hard", tag all questions with that exact level. If "Mixed 20/60/20", distribute as 20% Easy, 60% Medium, and 20% Hard.
5. CRITICAL DATABASE & FORMATTING CONSTRAINTS:
   - NEVER put raw <svg> or HTML markup inside Question, Option_A..Option_D, or Explanation.
   - Keep Option_A..Option_D concise (strictly under 180 characters).
   - If a question has a figure/circuit/graph, set Image_File to "<Question_ID>.svg" (e.g. "${firstId}.svg") and include the standalone SVG XML in the svgs array.
   - If options A–D are diagrams, set Option_A..Option_D to short labels like "Circuit (A)".."Circuit (D)" (or "Graph (A)".."Graph (D)"), set OptA_Image_File..OptD_Image_File to "<Question_ID>_A.svg".."<Question_ID>_D.svg", and provide all 4 standalone SVGs in the svgs array.
   - Use clean Unicode math notation (Ω, μ, π, Δ, ±, ×, −, °, √, superscripts ⁻⁶, ², ⁻¹, subscripts ₁, ₂).
6. HYPER-REALISTIC SVG STANDARDS:
   - Every SVG must be valid standalone XML (<svg xmlns='http://www.w3.org/2000/svg' viewBox='...' width='...' height='...'>...</svg>) with unique namespaced IDs inside <defs>, soft shaded card backdrop, accurate physics symbols, and zero text overlap.
7. MANDATORY PHYSICS VERIFICATION:
   - Solve every problem from first principles and verify Correct_Ans ("A", "B", "C", or "D"), sourceRef (original question number/code from the PDF/image), and formulaNote (key equation used).`;

  const topicPromptPhrase = args.autoDetectTopic
    ? "auto-detecting the exact JEE Main Physics Topic from the 20 approved topics"
    : `for topic "${args.topic}"`;

  const userPrompt =
    args.rawText && args.rawText.trim()
      ? `Extract, independently solve, and convert all JEE Main Physics MCQs from this source (${topicPromptPhrase}) starting at Question_ID "${firstId}" (Language mode: ${args.languageMode}, Difficulty mode: ${args.difficultyMode}):\n\n${args.rawText}`
      : `Extract, independently solve, and convert all JEE Main Physics MCQs visible in the uploaded file(s) (${topicPromptPhrase}) starting at Question_ID "${firstId}" (Language mode: ${args.languageMode}, Difficulty mode: ${args.difficultyMode}). Recreate every figure, circuit, apparatus, or graph as a publication-grade standalone SVG.`;

  const resolveDetectedTopic = (rawDetected?: unknown, firstQTopic?: unknown): ApprovedTopic => {
    if (!args.autoDetectTopic) {
      return (matchApprovedTopicFuzzy(args.topic) || "Kinematics");
    }
    if (typeof rawDetected === "string") {
      const m = matchApprovedTopicFuzzy(rawDetected);
      if (m) return m;
    }
    if (typeof firstQTopic === "string") {
      const m = matchApprovedTopicFuzzy(firstQTopic);
      if (m) return m;
    }
    return matchApprovedTopicFuzzy(args.topic) || "Kinematics";
  };

  const runGemini = async () => {
    const ai = getAiClient();
    const parts: Array<
      | { text: string }
      | { inlineData: { mimeType: string; data: string } }
    > = [];
    for (const f of args.files) {
      parts.push({
        inlineData: { mimeType: f.mimeType, data: f.base64 },
      });
    }
    parts.push({ text: userPrompt });

    const response = await generateContentWithRetry(ai, {
      contents: { parts },
      config: {
        systemInstruction,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            detectedTopic: { type: Type.STRING },
            questions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  Question_ID: { type: Type.STRING },
                  Topic: { type: Type.STRING },
                  Difficulty: { type: Type.STRING },
                  Language: { type: Type.STRING },
                  Question: { type: Type.STRING },
                  Option_A: { type: Type.STRING },
                  Option_B: { type: Type.STRING },
                  Option_C: { type: Type.STRING },
                  Option_D: { type: Type.STRING },
                  Correct_Ans: { type: Type.STRING },
                  Explanation: { type: Type.STRING },
                  Image_File: { type: Type.STRING },
                  OptA_Image_File: { type: Type.STRING },
                  OptB_Image_File: { type: Type.STRING },
                  OptC_Image_File: { type: Type.STRING },
                  OptD_Image_File: { type: Type.STRING },
                  Explanation_Image_File: { type: Type.STRING },
                  sourceRef: { type: Type.STRING },
                  formulaNote: { type: Type.STRING },
                },
                required: [
                  "Question_ID",
                  "Difficulty",
                  "Language",
                  "Question",
                  "Option_A",
                  "Option_B",
                  "Option_C",
                  "Option_D",
                  "Correct_Ans",
                  "Explanation",
                ],
              },
            },
            svgs: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  filename: { type: Type.STRING },
                  svgXml: { type: Type.STRING },
                },
                required: ["filename", "svgXml"],
              },
            },
          },
          required: ["detectedTopic", "questions", "svgs"],
        },
      },
    });
    return JSON.parse((response.text ?? "{}").trim());
  };

  if (args.provider === "openai") {
    const parsed = await callOpenAiExtract({
      systemInstruction,
      userPrompt,
      files: args.files,
    });
    const qs = (parsed.questions as Array<Partial<QuestionRow>>) || [];
    return {
      detectedTopic: resolveDetectedTopic(parsed.detectedTopic, qs[0]?.Topic),
      questions: qs,
      svgs: (parsed.svgs as Array<{ filename: string; svgXml: string }>) || [],
      usedProvider: "openai",
    };
  }

  if (args.provider === "gemini") {
    const parsed = await runGemini();
    const qs = (parsed.questions as Array<Partial<QuestionRow>>) || [];
    return {
      detectedTopic: resolveDetectedTopic(parsed.detectedTopic, qs[0]?.Topic),
      questions: qs,
      svgs: parsed.svgs || [],
      usedProvider: "gemini",
    };
  }

  // "auto": Try Gemini first (if configured), seamlessly fall back to OpenAI (if configured)
  if (hasGeminiKey()) {
    try {
      const parsed = await runGemini();
      const qs = (parsed.questions as Array<Partial<QuestionRow>>) || [];
      return {
        detectedTopic: resolveDetectedTopic(parsed.detectedTopic, qs[0]?.Topic),
        questions: qs,
        svgs: parsed.svgs || [],
        usedProvider: "gemini",
      };
    } catch (geminiErr: unknown) {
      if (hasOpenAiKey()) {
        const parsed = await callOpenAiExtract({
          systemInstruction,
          userPrompt,
          files: args.files,
        });
        const qs = (parsed.questions as Array<Partial<QuestionRow>>) || [];
        return {
          detectedTopic: resolveDetectedTopic(parsed.detectedTopic, qs[0]?.Topic),
          questions: qs,
          svgs:
            (parsed.svgs as Array<{ filename: string; svgXml: string }>) || [],
          usedProvider: "openai",
        };
      }
      throw geminiErr;
    }
  } else if (hasOpenAiKey()) {
    const parsed = await callOpenAiExtract({
      systemInstruction,
      userPrompt,
      files: args.files,
    });
    const qs = (parsed.questions as Array<Partial<QuestionRow>>) || [];
    return {
      detectedTopic: resolveDetectedTopic(parsed.detectedTopic, qs[0]?.Topic),
      questions: qs,
      svgs: (parsed.svgs as Array<{ filename: string; svgXml: string }>) || [],
      usedProvider: "openai",
    };
  } else {
    throw new Error(
      "Neither GEMINI_API_KEY nor OPENAI_API_KEY is configured in Settings > Secrets."
    );
  }
}

function getNextSequentialStartId(lastId: string): string {
  const { prefix, num, pad } = parseStartId(lastId);
  return formatSeqId(prefix, num + 1, pad);
}

function getUniqueQuestionIds(questions: QuestionRow[]): string[] {
  const ids: string[] = [];
  for (const q of questions) {
    if (q.Question_ID && !ids.includes(q.Question_ID)) {
      ids.push(q.Question_ID);
    }
  }
  return ids;
}

function buildMatchingBaseName(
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

function normalizeAndSequenceExtracted(args: {
  rawQuestions: Array<Partial<QuestionRow>>;
  rawSvgs: Array<{ filename: string; svgXml: string }>;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  startId: string;
  maxUniqueCap?: number;
}): {
  questions: QuestionRow[];
  svgs: Record<string, string>;
  startId: string;
  endId: string;
  baseName: string;
  xlsxFilename: string;
  zipFilename: string;
  xlsxBuffer: Buffer;
} {
  const { prefix, num, pad } = parseStartId(args.startId);
  const oldToNewId = new Map<string, string>();
  let nextNum = num;
  const maxCap = args.maxUniqueCap || Math.max(adminSetRules.targetSetSize * 2, 60);

  const defaultDiff: DifficultyLevel =
    args.difficultyMode === "Hard"
      ? "Hard"
      : args.difficultyMode === "Medium"
      ? "Medium"
      : "Easy";

  const questions: QuestionRow[] = [];

  for (let i = 0; i < args.rawQuestions.length; i++) {
    const item = args.rawQuestions[i];
    const origId = (
      item.Question_ID || `Q${String(i + 1).padStart(3, "0")}`
    ).trim();

    if (!oldToNewId.has(origId)) {
      if (oldToNewId.size >= maxCap) continue;
      oldToNewId.set(origId, formatSeqId(prefix, nextNum, pad));
      nextNum++;
    }
    const finalId = oldToNewId.get(origId)!;

    const remapImg = (f?: string) => {
      if (!f || !f.trim()) return "";
      const trimmed = f.trim();
      for (const [oldId, newId] of oldToNewId.entries()) {
        if (trimmed.toUpperCase().startsWith(oldId.toUpperCase())) {
          return newId + trimmed.slice(oldId.length);
        }
      }
      return trimmed.replace(/^Q\d+/i, finalId);
    };

    const diff: DifficultyLevel =
      item.Difficulty === "Easy" ||
      item.Difficulty === "Medium" ||
      item.Difficulty === "Hard"
        ? item.Difficulty
        : defaultDiff;

    const ans: "A" | "B" | "C" | "D" =
      item.Correct_Ans === "A" ||
      item.Correct_Ans === "B" ||
      item.Correct_Ans === "C" ||
      item.Correct_Ans === "D"
        ? item.Correct_Ans
        : "A";

    const lang: "en" | "hi" = item.Language === "hi" ? "hi" : "en";

    questions.push({
      Question_ID: finalId,
      Course: "JEE Main",
      Subject: "Physics",
      Sub_Subject: "",
      Topic: args.topic,
      Difficulty: diff,
      Language: lang,
      Question: (item.Question || "").trim(),
      Option_A: (item.Option_A || "").trim().slice(0, 190),
      Option_B: (item.Option_B || "").trim().slice(0, 190),
      Option_C: (item.Option_C || "").trim().slice(0, 190),
      Option_D: (item.Option_D || "").trim().slice(0, 190),
      Correct_Ans: ans,
      Explanation: (item.Explanation || "").trim(),
      Image_File: remapImg(item.Image_File),
      OptA_Image_File: remapImg(item.OptA_Image_File),
      OptB_Image_File: remapImg(item.OptB_Image_File),
      OptC_Image_File: remapImg(item.OptC_Image_File),
      OptD_Image_File: remapImg(item.OptD_Image_File),
      Explanation_Image_File: remapImg(item.Explanation_Image_File),
      Also_Link_Courses: "",
      sourceRef:
        item.sourceRef || `Q${String(oldToNewId.size).padStart(2, "0")}`,
      formulaNote: item.formulaNote || "",
    });
  }

  const svgs: Record<string, string> = {};
  for (const s of args.rawSvgs || []) {
    if (!s.filename || !s.svgXml) continue;
    let remappedName = s.filename.trim();
    for (const [oldId, newId] of oldToNewId.entries()) {
      if (remappedName.toUpperCase().startsWith(oldId.toUpperCase())) {
        remappedName = newId + remappedName.slice(oldId.length);
        break;
      }
    }
    svgs[remappedName] = s.svgXml;
  }

  const uniqueIds = Array.from(oldToNewId.values());
  const firstFinalId = uniqueIds[0] || formatSeqId(prefix, num, pad);
  const lastFinalId = uniqueIds[uniqueIds.length - 1] || firstFinalId;

  const baseName = buildMatchingBaseName(
    args.topic,
    args.difficultyMode,
    firstFinalId,
    lastFinalId
  );
  const xlsxFilename = `${baseName}.xlsx`;
  const zipFilename = `${baseName}.zip`;

  const xlsxBuffer = buildExcelBufferFromQuestions(questions);

  return {
    questions,
    svgs,
    startId: firstFinalId,
    endId: lastFinalId,
    baseName,
    xlsxFilename,
    zipFilename,
    xlsxBuffer,
  };
}

function buildExcelBufferFromQuestions(questions: QuestionRow[]): Buffer {
  const aoa: string[][] = [
    Array.from(EXCEL_HEADERS),
    ...questions.map((q) => [
      q.Question_ID,
      "JEE Main",
      "Physics",
      "",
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
      q.Image_File,
      q.OptA_Image_File,
      q.OptB_Image_File,
      q.OptC_Image_File,
      q.OptD_Image_File,
      q.Explanation_Image_File,
      q.Also_Link_Courses,
    ]),
  ];

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws["!cols"] = [
    { wch: 12 },
    { wch: 12 },
    { wch: 10 },
    { wch: 12 },
    { wch: 30 },
    { wch: 12 },
    { wch: 10 },
    { wch: 55 },
    { wch: 24 },
    { wch: 24 },
    { wch: 24 },
    { wch: 24 },
    { wch: 12 },
    { wch: 60 },
    { wch: 16 },
    { wch: 16 },
    { wch: 16 },
    { wch: 16 },
    { wch: 16 },
    { wch: 20 },
    { wch: 16 },
  ];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Template");
  return XLSX.write(wb, {
    type: "buffer",
    bookType: "xlsx",
  }) as Buffer;
}

async function buildMatchingZipBuffer(
  svgs: Record<string, string>,
  baseName: string
): Promise<Buffer> {
  const zip = new JSZip();
  const entries = Object.entries(svgs);
  if (entries.length === 0) {
    zip.file(
      "MANIFEST.txt",
      `Diagram archive for ${baseName}\nNo standalone SVG diagrams were required for this question set.`
    );
  } else {
    for (const [svgName, svgXml] of entries) {
      zip.file(svgName, svgXml);
    }
  }
  return zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
  });
}

function advanceGlobalAndChatSequence(lastUsedId: string, chatId?: string): string {
  const nextId = getNextSequentialStartId(lastUsedId);
  const currentGlobal = parseStartId(adminSetRules.nextGlobalStartId);
  const candidate = parseStartId(nextId);
  if (candidate.num >= currentGlobal.num) {
    adminSetRules.nextGlobalStartId = nextId;
  }
  if (chatId) {
    const cfg = getChatConfig(chatId);
    cfg.startId = adminSetRules.nextGlobalStartId;
    chatConfigs.set(chatId, cfg);
  }
  saveArchivesToDisk();
  return adminSetRules.nextGlobalStartId;
}

async function createAndStoreArchiveBundle(args: {
  questions: QuestionRow[];
  svgs: Record<string, string>;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  source: "telegram" | "studio";
  chatId?: string;
  senderName?: string;
}): Promise<{
  archive: GeneratedArchiveBundle;
  xlsxBuffer: Buffer;
  zipBuffer: Buffer;
  nextStartId: string;
}> {
  const uniqueIds = getUniqueQuestionIds(args.questions);
  const startId = uniqueIds[0] || adminSetRules.nextGlobalStartId;
  const endId = uniqueIds[uniqueIds.length - 1] || startId;
  const baseName = buildMatchingBaseName(
    args.topic,
    args.difficultyMode,
    startId,
    endId
  );
  const xlsxFilename = `${baseName}.xlsx`;
  const zipFilename = `${baseName}.zip`;

  const xlsxBuffer = buildExcelBufferFromQuestions(args.questions);
  const zipBuffer = await buildMatchingZipBuffer(args.svgs, baseName);

  const archive: GeneratedArchiveBundle = {
    id: `arch_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
    baseName,
    xlsxFilename,
    zipFilename,
    topic: args.topic,
    difficultyMode: args.difficultyMode,
    startId,
    endId,
    uniqueQuestionCount: uniqueIds.length,
    svgCount: Object.keys(args.svgs).length,
    questions: args.questions,
    svgs: args.svgs,
    xlsxBase64: xlsxBuffer.toString("base64"),
    zipBase64: zipBuffer.toString("base64"),
    createdAt: new Date().toISOString(),
    source: args.source,
    chatId: args.chatId,
    senderName: args.senderName,
  };

  generatedArchives.unshift(archive);
  if (generatedArchives.length > MAX_GENERATED_ARCHIVES) {
    generatedArchives.length = MAX_GENERATED_ARCHIVES;
  }

  const nextStartId = advanceGlobalAndChatSequence(endId, args.chatId);
  return { archive, xlsxBuffer, zipBuffer, nextStartId };
}

function sliceAccumulatorQuestions(
  questions: QuestionRow[],
  svgs: Record<string, string>,
  countToTake: number,
  nextRemainderStartId: string
): {
  takenQuestions: QuestionRow[];
  takenSvgs: Record<string, string>;
  remainingQuestions: QuestionRow[];
  remainingSvgs: Record<string, string>;
} {
  const uniqueIds = getUniqueQuestionIds(questions);
  const takenSet = new Set(uniqueIds.slice(0, countToTake));
  const takenQuestions = questions.filter((q) => takenSet.has(q.Question_ID));
  const rawRemainingQuestions = questions.filter(
    (q) => !takenSet.has(q.Question_ID)
  );

  const takenSvgs: Record<string, string> = {};
  const rawRemainingSvgs: Array<{ filename: string; svgXml: string }> = [];

  for (const [k, xml] of Object.entries(svgs)) {
    const matchesTaken = Array.from(takenSet).some((qid) =>
      k.toUpperCase().startsWith(qid.toUpperCase())
    );
    if (matchesTaken) {
      takenSvgs[k] = xml;
    } else {
      rawRemainingSvgs.push({ filename: k, svgXml: xml });
    }
  }

  if (rawRemainingQuestions.length === 0) {
    return {
      takenQuestions,
      takenSvgs,
      remainingQuestions: [],
      remainingSvgs: {},
    };
  }

  // Re-sequence overflow questions starting cleanly at nextRemainderStartId (e.g. Q021)
  const resequencedRemainder = normalizeAndSequenceExtracted({
    rawQuestions: rawRemainingQuestions,
    rawSvgs: rawRemainingSvgs,
    topic: rawRemainingQuestions[0].Topic as ApprovedTopic,
    difficultyMode: "Easy",
    startId: nextRemainderStartId,
    maxUniqueCap: 200,
  });

  // Preserve original difficulty values on remaining questions
  const finalRemainingQuestions = resequencedRemainder.questions.map(
    (rq, idx) => ({
      ...rq,
      Difficulty:
        rawRemainingQuestions[idx]?.Difficulty || rq.Difficulty,
    })
  );

  return {
    takenQuestions,
    takenSvgs,
    remainingQuestions: finalRemainingQuestions,
    remainingSvgs: resequencedRemainder.svgs,
  };
}

function isAllowedTelegramChat(chatId: string): boolean {
  if (!teamRestrictEnabled) return true;
  if (runtimeAllowedTeam.size === 0) return true;
  return runtimeAllowedTeam.has(String(chatId).trim());
}

function verifyWebhookSecretHeader(headerVal: string | undefined): boolean {
  const expected = runtimeWebhookSecret;
  if (!headerVal || !expected) return false;
  const a = Buffer.from(headerVal);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  text: string
): Promise<void> {
  try {
    await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
      }),
    });
  } catch {
    // non-fatal notification failure
  }
}

async function sendTelegramDocumentBuffer(
  botToken: string,
  chatId: string,
  fileName: string,
  buffer: Buffer,
  mimeType: string,
  caption?: string
): Promise<void> {
  const form = new FormData();
  form.append("chat_id", String(chatId).trim());
  if (caption) {
    form.append("caption", caption.slice(0, 950));
  }
  form.append(
    "document",
    new Blob([new Uint8Array(buffer)], { type: mimeType }),
    fileName
  );
  const r = await fetch(
    `https://api.telegram.org/bot${botToken}/sendDocument`,
    {
      method: "POST",
      body: form,
    }
  );
  const j = (await r.json()) as { ok?: boolean; description?: string };
  if (!r.ok || !j.ok) {
    throw new Error(j.description || `Failed to send ${fileName} to Telegram`);
  }
}

async function downloadTelegramFile(
  botToken: string,
  fileId: string,
  fallbackName: string,
  fallbackMime: string
): Promise<{
  base64: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}> {
  const metaRes = await fetch(
    `https://api.telegram.org/bot${botToken}/getFile?file_id=${encodeURIComponent(
      fileId
    )}`
  );
  const metaJson = (await metaRes.json()) as {
    ok?: boolean;
    result?: { file_path?: string; file_size?: number };
    description?: string;
  };

  if (!metaRes.ok || !metaJson.ok || !metaJson.result?.file_path) {
    throw new Error(
      metaJson.description || "Could not fetch Telegram file metadata."
    );
  }

  const filePath = metaJson.result.file_path;
  if (
    !/^[a-zA-Z0-9_./-]+$/.test(filePath) ||
    filePath.includes("..") ||
    filePath.startsWith("/")
  ) {
    throw new Error("Rejected invalid Telegram file path.");
  }

  if (
    metaJson.result.file_size &&
    metaJson.result.file_size > MAX_TELEGRAM_FILE_BYTES
  ) {
    throw new Error("Telegram file exceeds 20 MB limit.");
  }

  const fileRes = await fetch(
    `https://api.telegram.org/file/bot${botToken}/${filePath}`
  );
  if (!fileRes.ok) {
    throw new Error(`Failed to download Telegram file (HTTP ${fileRes.status})`);
  }

  const arrayBuf = await fileRes.arrayBuffer();
  if (arrayBuf.byteLength > MAX_TELEGRAM_FILE_BYTES) {
    throw new Error("Telegram file exceeds 20 MB limit.");
  }

  const ext = path.extname(filePath).toLowerCase();
  let inferredMime = fallbackMime;
  if (ext === ".pdf") inferredMime = "application/pdf";
  else if (ext === ".png") inferredMime = "image/png";
  else if (ext === ".jpg" || ext === ".jpeg") inferredMime = "image/jpeg";
  else if (ext === ".webp") inferredMime = "image/webp";

  const base64 = Buffer.from(arrayBuf).toString("base64");
  const safeName = path.basename(fallbackName || filePath);

  return {
    base64,
    fileName: safeName,
    mimeType: inferredMime,
    sizeBytes: arrayBuf.byteLength,
  };
}

interface TelegramUpdatePayload {
  update_id?: number;
  message?: {
    message_id?: number;
    date?: number;
    chat?: { id?: number | string };
    from?: { first_name?: string; last_name?: string; username?: string };
    caption?: string;
    text?: string;
    document?: {
      file_id?: string;
      file_name?: string;
      mime_type?: string;
      file_size?: number;
    };
    photo?: Array<{
      file_id?: string;
      file_size?: number;
      width?: number;
      height?: number;
    }>;
  };
}

async function finalizeAndSendTelegramBundle(args: {
  botToken: string;
  chatId: string;
  senderName: string;
  questions: QuestionRow[];
  svgs: Record<string, string>;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  usedProvider: string;
  overflowNotice?: string;
}): Promise<GeneratedArchiveBundle> {
  const { archive, xlsxBuffer, zipBuffer, nextStartId } =
    await createAndStoreArchiveBundle({
      questions: args.questions,
      svgs: args.svgs,
      topic: args.topic,
      difficultyMode: args.difficultyMode,
      source: "telegram",
      chatId: args.chatId,
      senderName: args.senderName,
    });

  // Build concise answer key summary
  const seenIds = new Set<string>();
  const keyLines: string[] = [];
  for (const q of args.questions) {
    if (!seenIds.has(q.Question_ID)) {
      seenIds.add(q.Question_ID);
      keyLines.push(
        `${q.Question_ID}${q.sourceRef ? ` (${q.sourceRef})` : ""}: Ans ${
          q.Correct_Ans
        }${q.Image_File ? ` [${q.Image_File}]` : ""}`
      );
    }
  }

  const summaryCaption = `✅ ${archive.xlsxFilename} (${archive.uniqueQuestionCount} Questions: ${archive.startId}–${archive.endId})\n📚 Topic: ${args.topic} | Mode: ${
    args.difficultyMode
  } | Next Set Starts At: ${nextStartId}\n\nVerified Answer Key:\n${keyLines.join("\n")}`;

  // 1. Send <Topic>_<Difficulty>_<StartID>-<EndID>.xlsx
  await sendTelegramDocumentBuffer(
    args.botToken,
    args.chatId,
    archive.xlsxFilename,
    xlsxBuffer,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    summaryCaption
  );

  // 2. Always send matching <Topic>_<Difficulty>_<StartID>-<EndID>.zip (exact same base filename!)
  const svgEntries = Object.entries(args.svgs);
  await sendTelegramDocumentBuffer(
    args.botToken,
    args.chatId,
    archive.zipFilename,
    zipBuffer,
    "application/zip",
    `📐 ${archive.zipFilename} — Matching diagram bundle (${
      svgEntries.length > 0
        ? `${svgEntries.length} standalone SVG file(s): ${svgEntries
            .map(([k]) => k)
            .join(", ")}`
        : "0 diagrams required for this set"
    })${args.overflowNotice ? `\n\n${args.overflowNotice}` : ""}`
  );

  return archive;
}

async function autoProcessAndReplyTelegramItem(
  botToken: string,
  item: TelegramInboxItem,
  chatConfig: ChatTargetConfig,
  shouldAutoDetectTopic: boolean
): Promise<void> {
  item.autoReplyStatus = "pending";

  const files: Array<{ base64: string; mimeType: string; name?: string }> = [];
  if (item.base64 && ALLOWED_MIME_TYPES.has(item.mimeType)) {
    files.push({
      base64: item.base64,
      mimeType: item.mimeType,
      name: item.fileName,
    });
  }

  try {
    // Check if there is an active partial accumulation set for this chat
    const existingAcc = chatAccumulators.get(item.chatId);
    const existingUniqueIds = existingAcc
      ? getUniqueQuestionIds(existingAcc.questions)
      : [];
    const effectiveUploadStartId =
      existingUniqueIds.length > 0
        ? getNextSequentialStartId(
            existingUniqueIds[existingUniqueIds.length - 1]
          )
        : chatConfig.startId;

    const targetSize = adminSetRules.targetSetSize;
    const isLocked = adminSetRules.lockSetSize;

    await sendTelegramMessage(
      botToken,
      item.chatId,
      `⏳ Solving Physics MCQs & generating standalone SVGs...\n• Topic: ${
        existingAcc
          ? `${existingAcc.topic} (Continuing Active Set)`
          : shouldAutoDetectTopic
          ? "Auto-Detecting from image/PDF (20 JEE Main Topics)"
          : chatConfig.topic
      }\n• Difficulty: ${chatConfig.difficultyMode}\n• Continuing Sequence From: ${effectiveUploadStartId}${
        isLocked
          ? ` (Locked Set Rule: ${existingUniqueIds.length}/${targetSize} collected so far)`
          : ""
      }`
    );

    const extracted = await runUniversalPhysicsExtraction({
      files,
      rawText: !item.base64 ? item.textContent : undefined,
      topic: existingAcc ? existingAcc.topic : chatConfig.topic,
      autoDetectTopic: existingAcc ? false : shouldAutoDetectTopic,
      difficultyMode: chatConfig.difficultyMode,
      languageMode: chatConfig.languageMode,
      startId: effectiveUploadStartId,
      provider: "auto",
    });

    if (!extracted.questions || extracted.questions.length === 0) {
      throw new Error(
        "No Physics MCQs detected in the uploaded file. Please send a clear photo or PDF of MCQ questions."
      );
    }

    const finalTopic: ApprovedTopic = existingAcc
      ? existingAcc.topic
      : extracted.detectedTopic || chatConfig.topic;

    const newlySequenced = normalizeAndSequenceExtracted({
      rawQuestions: extracted.questions,
      rawSvgs: extracted.svgs,
      topic: finalTopic,
      difficultyMode: chatConfig.difficultyMode,
      startId: effectiveUploadStartId,
      maxUniqueCap: 100,
    });

    const newUniqueIds = getUniqueQuestionIds(newlySequenced.questions);

    // Merge into active chat accumulator
    const mergedQuestions: QuestionRow[] = existingAcc
      ? [...existingAcc.questions, ...newlySequenced.questions]
      : [...newlySequenced.questions];
    const mergedSvgs: Record<string, string> = existingAcc
      ? { ...existingAcc.svgs, ...newlySequenced.svgs }
      : { ...newlySequenced.svgs };
    const setStartId = existingAcc
      ? existingAcc.setStartId
      : newlySequenced.startId;

    const totalUniqueIds = getUniqueQuestionIds(mergedQuestions);

    // If Lock Set Size is ON and we still have fewer than targetSetSize questions:
    if (isLocked && totalUniqueIds.length < targetSize) {
      const updatedAcc: ActiveSetAccumulator = {
        chatId: item.chatId,
        topic: finalTopic,
        difficultyMode: chatConfig.difficultyMode,
        languageMode: chatConfig.languageMode,
        setStartId,
        questions: mergedQuestions,
        svgs: mergedSvgs,
        uploadCount: (existingAcc?.uploadCount || 0) + 1,
        updatedAt: new Date().toISOString(),
        usedProvider: extracted.usedProvider,
      };
      chatAccumulators.set(item.chatId, updatedAcc);

      const remainingNeeded = targetSize - totalUniqueIds.length;
      const lastCollectedId = totalUniqueIds[totalUniqueIds.length - 1];
      const nextExpectedId = getNextSequentialStartId(lastCollectedId);
      const parsedSetStart = parseStartId(setStartId);
      const targetEndId = formatSeqId(
        parsedSetStart.prefix,
        parsedSetStart.num + targetSize - 1,
        parsedSetStart.pad
      );

      const partialBaseName = buildMatchingBaseName(
        finalTopic,
        chatConfig.difficultyMode,
        setStartId,
        lastCollectedId
      );

      item.extractedBundle = {
        topic: finalTopic,
        difficultyMode: chatConfig.difficultyMode,
        startId: setStartId,
        endId: lastCollectedId,
        baseName: partialBaseName,
        xlsxFilename: `${partialBaseName}.xlsx`,
        zipFilename: `${partialBaseName}.zip`,
        questions: mergedQuestions,
        svgs: mergedSvgs,
        usedProvider: extracted.usedProvider,
      };
      item.autoReplyStatus = "accumulating";
      item.autoReplySummary = `${finalTopic}: ${totalUniqueIds.length}/${targetSize} MCQs accumulated (${setStartId}–${lastCollectedId}) — waiting for ${remainingNeeded} more`;

      await sendTelegramMessage(
        botToken,
        item.chatId,
        `📥 Added ${newUniqueIds.length} question(s) (${newlySequenced.startId}–${newlySequenced.endId}) to your active ${finalTopic} set!\n\n📊 Locked Set Progress: ${totalUniqueIds.length} / ${targetSize} questions collected (${setStartId}–${lastCollectedId})\n⏳ Remaining Needed: ${remainingNeeded} more question(s) to complete ${setStartId}–${targetEndId}\n\n👉 Please upload the next image/PDF for the remaining ${remainingNeeded} question(s) (IDs will automatically continue from ${nextExpectedId}).\n\n💡 Commands: /export (force-generate ${totalUniqueIds.length}-question set now) | /setsize 30 (Admin change target size) | /resetset (clear active buffer)`
      );
      return;
    }

    // Otherwise, we have reached (or exceeded) targetSetSize (or lockSetSize is disabled)!
    let workingQuestions = mergedQuestions;
    let workingSvgs = mergedSvgs;
    let lastGeneratedArchive: GeneratedArchiveBundle | null = null;

    if (!isLocked) {
      // Finalize all collected questions in one set
      chatAccumulators.delete(item.chatId);
      lastGeneratedArchive = await finalizeAndSendTelegramBundle({
        botToken,
        chatId: item.chatId,
        senderName: item.senderName,
        questions: workingQuestions,
        svgs: workingSvgs,
        topic: finalTopic,
        difficultyMode: chatConfig.difficultyMode,
        usedProvider: extracted.usedProvider,
      });
    } else {
      // Finalize in exact batches of targetSize (e.g., 20 or 30 questions per set)
      while (getUniqueQuestionIds(workingQuestions).length >= targetSize) {
        const currentIds = getUniqueQuestionIds(workingQuestions);
        const batchEndId = currentIds[targetSize - 1];
        const nextSetStartId = getNextSequentialStartId(batchEndId);

        const sliced = sliceAccumulatorQuestions(
          workingQuestions,
          workingSvgs,
          targetSize,
          nextSetStartId
        );

        const remUniqueCount = getUniqueQuestionIds(
          sliced.remainingQuestions
        ).length;
        const overflowNotice =
          remUniqueCount > 0 && remUniqueCount < targetSize
            ? `⏭️ ${remUniqueCount} extra question(s) (${
                getUniqueQuestionIds(sliced.remainingQuestions)[0]
              }–${
                getUniqueQuestionIds(sliced.remainingQuestions)[
                  remUniqueCount - 1
                ]
              }) rolled over to start your next ${targetSize}-question set (${remUniqueCount}/${targetSize} collected — upload ${
                targetSize - remUniqueCount
              } more to complete it).`
            : undefined;

        lastGeneratedArchive = await finalizeAndSendTelegramBundle({
          botToken,
          chatId: item.chatId,
          senderName: item.senderName,
          questions: sliced.takenQuestions,
          svgs: sliced.takenSvgs,
          topic: finalTopic,
          difficultyMode: chatConfig.difficultyMode,
          usedProvider: extracted.usedProvider,
          overflowNotice,
        });

        workingQuestions = sliced.remainingQuestions;
        workingSvgs = sliced.remainingSvgs;
      }

      // If any overflow questions remain (< targetSize), keep them in the accumulator for the next set!
      const leftoverIds = getUniqueQuestionIds(workingQuestions);
      if (leftoverIds.length > 0) {
        chatAccumulators.set(item.chatId, {
          chatId: item.chatId,
          topic: finalTopic,
          difficultyMode: chatConfig.difficultyMode,
          languageMode: chatConfig.languageMode,
          setStartId: leftoverIds[0],
          questions: workingQuestions,
          svgs: workingSvgs,
          uploadCount: 1,
          updatedAt: new Date().toISOString(),
          usedProvider: extracted.usedProvider,
        });
      } else {
        chatAccumulators.delete(item.chatId);
      }
    }

    if (lastGeneratedArchive) {
      item.extractedBundle = {
        topic: lastGeneratedArchive.topic,
        difficultyMode: lastGeneratedArchive.difficultyMode,
        startId: lastGeneratedArchive.startId,
        endId: lastGeneratedArchive.endId,
        baseName: lastGeneratedArchive.baseName,
        xlsxFilename: lastGeneratedArchive.xlsxFilename,
        zipFilename: lastGeneratedArchive.zipFilename,
        questions: lastGeneratedArchive.questions,
        svgs: lastGeneratedArchive.svgs,
        usedProvider: extracted.usedProvider,
      };
      item.autoReplyStatus = "completed";
      item.autoReplySummary = `Generated & archived ${lastGeneratedArchive.xlsxFilename} + ${lastGeneratedArchive.zipFilename} (${lastGeneratedArchive.uniqueQuestionCount} MCQs, ${lastGeneratedArchive.svgCount} SVGs). Next ID: ${adminSetRules.nextGlobalStartId}`;
    }
  } catch (err: unknown) {
    const cleanErr = formatCleanApiError(err);
    item.autoReplyStatus = "failed";
    item.autoReplySummary = cleanErr;
    await sendTelegramMessage(
      botToken,
      item.chatId,
      `⚠️ Automatic extraction encountered an error: ${cleanErr}\n\nYour file "${item.fileName}" is saved in the JEE Physics Ingestion Studio inbox—open the Telegram Upload tab in the web app to extract or switch AI Engine (Gemini / OpenAI GPT-4o).`
    );
  }
}

async function ingestTelegramUpdate(
  botToken: string,
  update: TelegramUpdatePayload,
  sendAck: boolean
): Promise<TelegramInboxItem | null> {
  const msg = update.message;
  if (!msg || !msg.chat?.id) return null;

  const updateId = Number(update.update_id || 0);
  if (updateId > lastTelegramUpdateId) {
    lastTelegramUpdateId = updateId;
  }

  if (updateId > 0) {
    if (processedUpdateIds.has(updateId)) {
      return null;
    }
    processedUpdateIds.add(updateId);
  }

  const chatId = String(msg.chat.id);
  const senderParts = [
    msg.from?.first_name,
    msg.from?.last_name,
    msg.from?.username ? `@${msg.from.username}` : "",
  ].filter(Boolean);
  const senderName = senderParts.join(" ") || `Chat ${chatId}`;
  const caption = (msg.caption || "").trim();
  const textContent = (msg.text || "").trim();

  // Always allow /myid or /id so any team member or group can look up their Chat ID to be authorized
  if (
    textContent.toLowerCase().startsWith("/myid") ||
    textContent.toLowerCase().startsWith("/id")
  ) {
    if (sendAck) {
      const authorized = isAllowedTelegramChat(chatId);
      await sendTelegramMessage(
        botToken,
        chatId,
        `🆔 Telegram Chat ID: ${chatId}\n👤 User / Chat: ${senderName}\n🔐 Upload Permission: ${
          authorized
            ? "✅ Authorized (Ready to upload Physics photos/PDFs)"
            : "🔒 Restricted (Share this Chat ID with the Studio Admin to authorize)"
        }`
      );
    }
    return null;
  }

  if (!isAllowedTelegramChat(chatId)) {
    if (sendAck) {
      await sendTelegramMessage(
        botToken,
        chatId,
        `🔒 Access Restricted: Your Telegram Chat ID (${chatId}) is not yet on the authorized team allowlist.\n\nSend your Chat ID (${chatId}) to the Studio Admin so they can add you in the Telegram Upload → Team Access panel (or in TELEGRAM_ALLOWED_CHAT_IDS).`
      );
    }
    return null;
  }

  const currentCfg = getChatConfig(chatId);

  // Handle Bot Commands (/start, /help, /setsize, /lockset, /status, /export, /resetset, /topic, /difficulty, /startid)
  if (textContent.startsWith("/")) {
    const [cmdRaw, ...rest] = textContent.split(/\s+/);
    const cmd = cmdRaw.toLowerCase().split("@")[0];
    const argStr = rest.join(" ").trim();
    const activeAcc = chatAccumulators.get(chatId);
    const accCount = activeAcc
      ? getUniqueQuestionIds(activeAcc.questions).length
      : 0;

    if (cmd === "/start" || cmd === "/help") {
      if (sendAck) {
        await sendTelegramMessage(
          botToken,
          chatId,
          `JEE Main Physics Ingestion & SVG Bot is active!\n👤 Team Member: ${senderName} (Chat ID: ${chatId})\n\nSend any Physics MCQ photo or PDF. I will solve the questions, generate standalone SVGs, accumulate uploads until the locked set size (${adminSetRules.targetSetSize} questions) is reached, and reply with matching files:\n1. <Topic>_<Difficulty>_<StartID>-<EndID>.xlsx\n2. <Topic>_<Difficulty>_<StartID>-<EndID>.zip (exact same base filename!)\n\nCurrent Rules & Settings:\n• Target Set Size (Admin Rule): ${adminSetRules.targetSetSize} questions (${
            adminSetRules.lockSetSize ? "🔒 Locked" : "🔓 Unlocked"
          })\n• Active Partial Set: ${accCount} / ${
            adminSetRules.targetSetSize
          } collected\n• Next Question_ID Sequence: ${
            currentCfg.startId
          } (Never repeats)\n• Topic: ${
            currentCfg.topicPinnedByUser
              ? `${currentCfg.topic} (Pinned)`
              : "Auto-Detect from uploaded image/PDF"
          }\n• Difficulty: ${currentCfg.difficultyMode}\n\nAdmin & Team Commands:\n/setsize 30 — Change locked questions per set (e.g. 20, 30, 50)\n/lockset on|off — Toggle waiting for full set before generating\n/status — Check active accumulated question count & next ID\n/export — Force-generate current partial set immediately\n/resetset — Clear current partial set buffer\n/topic Kinematics (or /topic auto)\n/difficulty Easy\n/startid Q041`
        );
      }
      return null;
    }

    if (cmd === "/status") {
      if (sendAck) {
        const ids = activeAcc ? getUniqueQuestionIds(activeAcc.questions) : [];
        await sendTelegramMessage(
          botToken,
          chatId,
          `📊 Set & Sequence Status:\n• Admin Target Set Size: ${
            adminSetRules.targetSetSize
          } questions (${
            adminSetRules.lockSetSize ? "🔒 Locked" : "🔓 Unlocked"
          })\n• Active Set Progress: ${ids.length} / ${
            adminSetRules.targetSetSize
          } questions${
            ids.length > 0
              ? ` (${ids[0]}–${ids[ids.length - 1]} in ${activeAcc?.topic})`
              : ""
          }\n• Next Sequential Question_ID: ${
            ids.length > 0
              ? getNextSequentialStartId(ids[ids.length - 1])
              : currentCfg.startId
          }\n• Archived Sets Generated: ${generatedArchives.length}`
        );
      }
      return null;
    }

    if (cmd === "/setsize" && argStr) {
      const parsedSize = parseInt(argStr, 10);
      if (isNaN(parsedSize) || parsedSize < 1 || parsedSize > 200) {
        if (sendAck) {
          await sendTelegramMessage(
            botToken,
            chatId,
            `⚠️ Please specify a valid question count between 1 and 200 (e.g., /setsize 20 or /setsize 30).`
          );
        }
        return null;
      }
      adminSetRules.targetSetSize = parsedSize;
      saveArchivesToDisk();
      if (sendAck) {
        await sendTelegramMessage(
          botToken,
          chatId,
          `✅ Admin Rule Updated: Target Set Size is now locked at ${parsedSize} questions per set.\n📊 Active Set Progress: ${accCount} / ${parsedSize} collected.`
        );
      }
      return null;
    }

    if (cmd === "/lockset" && argStr) {
      const lower = argStr.toLowerCase();
      adminSetRules.lockSetSize =
        lower === "on" || lower === "true" || lower === "1" || lower === "yes";
      saveArchivesToDisk();
      if (sendAck) {
        await sendTelegramMessage(
          botToken,
          chatId,
          `✅ Set Lock Rule is now ${
            adminSetRules.lockSetSize
              ? `🔒 ON (Bot will accumulate uploads until ${adminSetRules.targetSetSize} questions are collected before generating matching .xlsx and .zip)`
              : "🔓 OFF (Bot will generate matching .xlsx and .zip immediately after every upload)"
          }.`
        );
      }
      return null;
    }

    if (cmd === "/export" || cmd === "/finish" || cmd === "/flush") {
      if (!activeAcc || activeAcc.questions.length === 0) {
        if (sendAck) {
          await sendTelegramMessage(
            botToken,
            chatId,
            `ℹ️ No partial questions are waiting in your active buffer. Upload a Physics photo or PDF first!`
          );
        }
        return null;
      }
      chatAccumulators.delete(chatId);
      if (sendAck) {
        await finalizeAndSendTelegramBundle({
          botToken,
          chatId,
          senderName,
          questions: activeAcc.questions,
          svgs: activeAcc.svgs,
          topic: activeAcc.topic,
          difficultyMode: activeAcc.difficultyMode,
          usedProvider: activeAcc.usedProvider,
        });
      }
      return null;
    }

    if (cmd === "/resetset" || cmd === "/clear") {
      chatAccumulators.delete(chatId);
      if (sendAck) {
        await sendTelegramMessage(
          botToken,
          chatId,
          `🗑️ Cleared active partial set buffer. Next upload will start cleanly at ${currentCfg.startId}.`
        );
      }
      return null;
    }

    if (cmd === "/topic" && argStr) {
      if (argStr.toLowerCase() === "auto") {
        const updated = { ...currentCfg, topicPinnedByUser: false };
        chatConfigs.set(chatId, updated);
        if (sendAck) {
          await sendTelegramMessage(
            botToken,
            chatId,
            `✅ Topic mode set to: Auto-Detect from each uploaded image/PDF`
          );
        }
        return null;
      }
      const { config: updated, explicitTopicInCaption } =
        parseCaptionHintsServer(argStr, currentCfg);
      if (explicitTopicInCaption) {
        chatConfigs.set(chatId, updated);
        if (sendAck) {
          await sendTelegramMessage(
            botToken,
            chatId,
            `✅ Default Topic set to: ${updated.topic} (send /topic auto anytime to re-enable automatic topic detection)`
          );
        }
      } else if (sendAck) {
        await sendTelegramMessage(
          botToken,
          chatId,
          `Could not match "${argStr}". Approved topics:\n${APPROVED_TOPICS.join(
            ", "
          )}\n\nOr send /topic auto to auto-detect.`
        );
      }
      return null;
    }

    if (cmd === "/difficulty" && argStr) {
      const { config: updated } = parseCaptionHintsServer(argStr, currentCfg);
      chatConfigs.set(chatId, updated);
      if (sendAck) {
        await sendTelegramMessage(
          botToken,
          chatId,
          `✅ Default Difficulty Mode set to: ${updated.difficultyMode}`
        );
      }
      return null;
    }

    if (cmd === "/startid" && argStr) {
      const { config: updated } = parseCaptionHintsServer(argStr, currentCfg);
      chatConfigs.set(chatId, updated);
      adminSetRules.nextGlobalStartId = updated.startId;
      saveArchivesToDisk();
      if (sendAck) {
        await sendTelegramMessage(
          botToken,
          chatId,
          `✅ Continuous Start Question_ID sequence set to: ${updated.startId}`
        );
      }
      return null;
    }
  }

  let downloaded: {
    base64: string;
    fileName: string;
    mimeType: string;
    sizeBytes: number;
  } | null = null;

  if (msg.document?.file_id) {
    const mime = msg.document.mime_type || "application/pdf";
    if (!ALLOWED_MIME_TYPES.has(mime)) {
      if (sendAck) {
        await sendTelegramMessage(
          botToken,
          chatId,
          `Unsupported file type (${mime}). Please send a PDF or image (PNG/JPG/WebP).`
        );
      }
      return null;
    }
    downloaded = await downloadTelegramFile(
      botToken,
      msg.document.file_id,
      msg.document.file_name || `telegram_doc_${Date.now()}.pdf`,
      mime
    );
  } else if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    const bestPhoto = msg.photo[msg.photo.length - 1];
    if (bestPhoto?.file_id) {
      downloaded = await downloadTelegramFile(
        botToken,
        bestPhoto.file_id,
        `telegram_photo_${Date.now()}.jpg`,
        "image/jpeg"
      );
    }
  } else if (!textContent) {
    return null;
  }

  const { config: effectiveCfg, explicitTopicInCaption } =
    parseCaptionHintsServer(
      caption || (!downloaded ? textContent : ""),
      currentCfg
    );
  chatConfigs.set(chatId, effectiveCfg);

  // Auto-detect topic from the uploaded image/PDF unless the user explicitly specified a topic in the caption or pinned one via /topic
  const shouldAutoDetectTopic =
    !explicitTopicInCaption && !effectiveCfg.topicPinnedByUser;

  const item: TelegramInboxItem = {
    id: `tg_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`,
    updateId,
    chatId,
    senderName,
    fileName: downloaded?.fileName || "telegram_text_snippet.txt",
    mimeType: downloaded?.mimeType || "text/plain",
    sizeBytes: downloaded?.sizeBytes || Buffer.byteLength(textContent, "utf8"),
    caption,
    textContent,
    receivedAt: new Date(
      msg.date ? msg.date * 1000 : Date.now()
    ).toISOString(),
    base64: downloaded?.base64,
    autoReplyStatus: "pending",
  };

  telegramInbox.unshift(item);
  if (telegramInbox.length > MAX_TELEGRAM_INBOX_ITEMS) {
    telegramInbox.length = MAX_TELEGRAM_INBOX_ITEMS;
  }

  if (sendAck) {
    await autoProcessAndReplyTelegramItem(
      botToken,
      item,
      effectiveCfg,
      shouldAutoDetectTopic
    );
  }

  return item;
}

async function pollTelegramUpdatesOnce(): Promise<number> {
  if (!hasTelegramToken() || isPollingInProgress) return 0;
  const botToken = process.env.TELEGRAM_BOT_TOKEN!.trim();
  isPollingInProgress = true;

  try {
    // Ensure any stale/broken webhook is removed so getUpdates polling receives all messages inside AI Studio
    if (!webhookClearedForPolling) {
      await fetch(
        `https://api.telegram.org/bot${botToken}/deleteWebhook?drop_pending_updates=false`
      );
      webhookClearedForPolling = true;
    }

    const offsetParam =
      lastTelegramUpdateId > 0
        ? `?offset=${lastTelegramUpdateId + 1}&timeout=1`
        : "?timeout=1";
    const tgRes = await fetch(
      `https://api.telegram.org/bot${botToken}/getUpdates${offsetParam}`
    );
    const tgJson = (await tgRes.json()) as {
      ok?: boolean;
      result?: TelegramUpdatePayload[];
    };

    lastPollAt = new Date().toISOString();

    if (!tgRes.ok || !tgJson.ok || !Array.isArray(tgJson.result)) {
      return 0;
    }

    let importedCount = 0;
    for (const upd of tgJson.result) {
      const added = await ingestTelegramUpdate(botToken, upd, true);
      if (added) importedCount++;
    }
    return importedCount;
  } catch {
    return 0;
  } finally {
    isPollingInProgress = false;
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "50mb" }));

  // Start automatic background Telegram polling loop (runs every 4s whenever TELEGRAM_BOT_TOKEN is configured)
  setInterval(() => {
    void pollTelegramUpdatesOnce();
  }, 4000);
  void pollTelegramUpdatesOnce();

  // GET /api/providers — returns boolean readiness flags only (never exposes keys/tokens)
  app.get("/api/providers", (_req, res) => {
    const appUrl = (process.env.APP_URL || "").replace(/\/+$/, "");
    res.json({
      geminiConfigured: hasGeminiKey(),
      openaiConfigured: hasOpenAiKey(),
      telegramConfigured: hasTelegramToken(),
      telegramAutoPolling: hasTelegramToken(),
      lastPollAt,
      webhookSecretConfigured: Boolean(
        process.env.TELEGRAM_WEBHOOK_SECRET?.trim()
      ),
      webhookEndpoint: appUrl
        ? `${appUrl}/api/telegram/webhook`
        : "/api/telegram/webhook",
      inboxCount: telegramInbox.length,
    });
  });

  // POST /api/extract-questions
  // Universal PDF/Image(s) & Text -> 21-Column JEE Main Physics MCQs + Standalone SVGs
  app.post("/api/extract-questions", async (req, res) => {
    try {
      const {
        files,
        fileBase64,
        mimeType,
        rawText,
        topic,
        autoDetectTopic = false,
        difficultyMode,
        languageMode = "en",
        startId = "Q001",
        provider = "auto",
      } = req.body as {
        files?: Array<{ base64: string; mimeType: string; name?: string }>;
        fileBase64?: string;
        mimeType?: string;
        rawText?: string;
        topic: string;
        autoDetectTopic?: boolean;
        difficultyMode: string;
        languageMode?: "en" | "en+hi";
        startId?: string;
        provider?: AiProviderChoice;
      };

      const normalizedFiles: Array<{
        base64: string;
        mimeType: string;
        name?: string;
      }> = [];
      if (Array.isArray(files) && files.length > 0) {
        for (const f of files) {
          if (f.base64 && f.mimeType && ALLOWED_MIME_TYPES.has(f.mimeType)) {
            normalizedFiles.push(f);
          }
        }
      } else if (
        fileBase64 &&
        mimeType &&
        ALLOWED_MIME_TYPES.has(mimeType)
      ) {
        normalizedFiles.push({ base64: fileBase64, mimeType });
      }

      const result = await runUniversalPhysicsExtraction({
        files: normalizedFiles,
        rawText,
        topic,
        autoDetectTopic: Boolean(autoDetectTopic) || topic === "Auto-Detect",
        difficultyMode,
        languageMode,
        startId,
        provider,
      });

      res.json(result);
    } catch (error: unknown) {
      res.status(503).json({ error: formatCleanApiError(error) });
    }
  });

  // POST /api/generate-svg
  app.post("/api/generate-svg", async (req, res) => {
    try {
      const {
        filename,
        prompt,
        questionContext,
        provider = "auto",
      } = req.body as {
        filename: string;
        prompt: string;
        questionContext?: string;
        provider?: AiProviderChoice;
      };

      const runGeminiSvg = async () => {
        const ai = getAiClient();
        const response = await generateContentWithRetry(ai, {
          contents: `Generate a publication-grade, technically accurate standalone SVG diagram for filename "${filename}".
Physics Context: ${questionContext || "JEE Main Physics"}
Diagram Instructions: ${prompt}
Requirements:
- Valid standalone SVG (<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 380 220' width='380' height='220'>...</svg>)
- Soft shaded card backdrop (#ffffff to #f8fafc linearGradient, rounded rect rx='10', stroke='#cbd5e1')
- Accurate physics symbols (resistors, inductors, capacitors, AC sources, batteries with long + / short thick - plates, diodes, axes with arrowheads, crisp labels in Segoe UI/Georgia)
- Zero overlapping text, zero disconnected wires.`,
          config: {
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                svgXml: {
                  type: Type.STRING,
                  description:
                    "Complete valid standalone <svg>...</svg> XML string",
                },
              },
              required: ["svgXml"],
            },
          },
        });
        return JSON.parse((response.text ?? "{}").trim());
      };

      if (provider === "openai") {
        const parsed = await callOpenAiGenerateSvg({
          filename,
          prompt,
          questionContext,
        });
        res.json({ ...parsed, usedProvider: "openai" });
        return;
      }

      if (provider === "gemini") {
        const parsed = await runGeminiSvg();
        res.json({ ...parsed, usedProvider: "gemini" });
        return;
      }

      if (hasGeminiKey()) {
        try {
          const parsed = await runGeminiSvg();
          res.json({ ...parsed, usedProvider: "gemini" });
        } catch (geminiErr: unknown) {
          if (hasOpenAiKey()) {
            const parsed = await callOpenAiGenerateSvg({
              filename,
              prompt,
              questionContext,
            });
            res.json({ ...parsed, usedProvider: "openai" });
          } else {
            throw geminiErr;
          }
        }
      } else if (hasOpenAiKey()) {
        const parsed = await callOpenAiGenerateSvg({
          filename,
          prompt,
          questionContext,
        });
        res.json({ ...parsed, usedProvider: "openai" });
      } else {
        throw new Error(
          "Neither GEMINI_API_KEY nor OPENAI_API_KEY is configured in Settings > Secrets."
        );
      }
    } catch (error: unknown) {
      res.status(503).json({ error: formatCleanApiError(error) });
    }
  });

  // =========================================================================
  // TELEGRAM BOT EASY UPLOAD & AUTONOMOUS AUTO-REPLY ROUTES
  // =========================================================================

  // POST /api/telegram/webhook — receives real-time PDF/Photo/Text updates from Telegram
  app.post("/api/telegram/webhook", async (req, res) => {
    try {
      const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
      if (!botToken || botToken === "MY_TELEGRAM_BOT_TOKEN") {
        res.status(503).json({ error: "TELEGRAM_BOT_TOKEN not configured" });
        return;
      }

      const secretHeader = req.header("x-telegram-bot-api-secret-token");
      if (!verifyWebhookSecretHeader(secretHeader)) {
        res.status(401).json({ error: "Invalid Telegram webhook secret" });
        return;
      }

      await ingestTelegramUpdate(
        botToken,
        req.body as TelegramUpdatePayload,
        true
      );
      res.json({ ok: true });
    } catch (error: unknown) {
      res.status(500).json({ error: formatCleanApiError(error) });
    }
  });

  // POST /api/telegram/setup-webhook — switches bot to live polling mode (recommended for AI Studio) or webhook
  app.post("/api/telegram/setup-webhook", async (_req, res) => {
    try {
      const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
      if (!botToken || botToken === "MY_TELEGRAM_BOT_TOKEN") {
        res.status(400).json({
          error:
            "TELEGRAM_BOT_TOKEN is not set. Add your @BotFather token in Settings > Secrets first.",
        });
        return;
      }

      // Clear any external webhook so background getUpdates polling works without hitting the Cloud Run proxy block
      await fetch(
        `https://api.telegram.org/bot${botToken}/deleteWebhook?drop_pending_updates=false`
      );
      webhookClearedForPolling = true;
      const importedCount = await pollTelegramUpdatesOnce();

      res.json({
        ok: true,
        webhookUrl: "Autonomous Background Polling (4s interval)",
        importedCount,
        message:
          "Cleared stale webhook and activated 24/7 background polling + auto-reply (.xlsx + images.zip).",
      });
    } catch (error: unknown) {
      res.status(500).json({ error: formatCleanApiError(error) });
    }
  });

  // POST /api/telegram/sync — pulls latest messages immediately via getUpdates
  app.post("/api/telegram/sync", async (_req, res) => {
    try {
      const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
      if (!botToken || botToken === "MY_TELEGRAM_BOT_TOKEN") {
        res.status(400).json({
          error:
            "TELEGRAM_BOT_TOKEN is not set. Add your @BotFather token in Settings > Secrets first.",
        });
        return;
      }

      webhookClearedForPolling = false;
      const importedCount = await pollTelegramUpdatesOnce();

      res.json({
        ok: true,
        importedCount,
        totalInbox: telegramInbox.length,
      });
    } catch (error: unknown) {
      res.status(500).json({ error: formatCleanApiError(error) });
    }
  });

  // GET /api/telegram/inbox — lists metadata for queued Telegram uploads
  app.get("/api/telegram/inbox", (_req, res) => {
    res.json({
      items: telegramInbox.map(
        ({ base64: _omit, extractedBundle, ...meta }) => ({
          ...meta,
          hasFile: Boolean(_omit),
          hasExtractedBundle: Boolean(extractedBundle),
          extractedQuestionCount: extractedBundle?.questions.length || 0,
          extractedSvgCount: extractedBundle
            ? Object.keys(extractedBundle.svgs).length
            : 0,
          extractedXlsxFilename: extractedBundle?.xlsxFilename || null,
        })
      ),
    });
  });

  // GET /api/telegram/team-access — returns current team access mode and authorized Chat IDs
  app.get("/api/telegram/team-access", (_req, res) => {
    const members = Array.from(runtimeAllowedTeam.values());
    res.json({
      restrictEnabled: teamRestrictEnabled,
      members,
      envString: members.map((m) => m.chatId).join(","),
    });
  });

  // POST /api/telegram/team-access — toggles open/allowlist mode or adds/removes team member Chat IDs
  app.post("/api/telegram/team-access", (req, res) => {
    const { action, chatId, label, restrictEnabled } = req.body as {
      action?: "add" | "remove" | "set-mode";
      chatId?: string;
      label?: string;
      restrictEnabled?: boolean;
    };

    if (action === "set-mode" && typeof restrictEnabled === "boolean") {
      teamRestrictEnabled = restrictEnabled;
    } else if (action === "add" && chatId) {
      const cleanedId = String(chatId).trim();
      if (!/^-?\d+$/.test(cleanedId)) {
        res.status(400).json({
          error:
            "Invalid Telegram Chat ID. Use a numeric ID (e.g. 123456789 for a user or -100123456789 for a team group).",
        });
        return;
      }
      runtimeAllowedTeam.set(cleanedId, {
        chatId: cleanedId,
        label: (label || "Team Member").trim(),
        addedAt: new Date().toISOString(),
        source: "studio",
      });
    } else if (action === "remove" && chatId) {
      runtimeAllowedTeam.delete(String(chatId).trim());
    }

    const members = Array.from(runtimeAllowedTeam.values());
    res.json({
      ok: true,
      restrictEnabled: teamRestrictEnabled,
      members,
      envString: members.map((m) => m.chatId).join(","),
    });
  });

  // GET /api/telegram/inbox/:id — fetches full payload (including base64 & pre-extracted bundle)
  app.get("/api/telegram/inbox/:id", (req, res) => {
    const item = telegramInbox.find((x) => x.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: "Telegram upload item not found." });
      return;
    }
    res.json({ item });
  });

  // DELETE /api/telegram/inbox/:id — clears an item from inbox
  app.delete("/api/telegram/inbox/:id", (req, res) => {
    const idx = telegramInbox.findIndex((x) => x.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: "Telegram upload item not found." });
      return;
    }
    telegramInbox.splice(idx, 1);
    res.json({ ok: true });
  });

  // GET /api/admin-rules — returns Admin Set Rules, active chat accumulators, and Generated Archives summary
  app.get("/api/admin-rules", (_req, res) => {
    const accumulators = Array.from(chatAccumulators.values()).map((acc) => {
      const ids = getUniqueQuestionIds(acc.questions);
      return {
        chatId: acc.chatId,
        topic: acc.topic,
        difficultyMode: acc.difficultyMode,
        setStartId: acc.setStartId,
        lastCollectedId: ids[ids.length - 1] || acc.setStartId,
        collectedCount: ids.length,
        targetSetSize: adminSetRules.targetSetSize,
        remainingNeeded: Math.max(0, adminSetRules.targetSetSize - ids.length),
        svgCount: Object.keys(acc.svgs).length,
        uploadCount: acc.uploadCount,
        updatedAt: acc.updatedAt,
      };
    });

    res.json({
      adminSetRules,
      accumulators,
      archives: generatedArchives.map(
        ({ xlsxBase64: _x, zipBase64: _z, questions: _q, svgs: _s, ...meta }) =>
          meta
      ),
    });
  });

  // POST /api/admin-rules — updates Admin Set Rules (targetSetSize e.g. 20/30, lockSetSize, nextGlobalStartId) or flushes/clears accumulator
  app.post("/api/admin-rules", async (req, res) => {
    try {
      const {
        targetSetSize,
        lockSetSize,
        nextGlobalStartId,
        action,
        chatId,
      } = req.body as {
        targetSetSize?: number;
        lockSetSize?: boolean;
        nextGlobalStartId?: string;
        action?: "flush-accumulator" | "clear-accumulator";
        chatId?: string;
      };

      if (
        typeof targetSetSize === "number" &&
        !isNaN(targetSetSize) &&
        targetSetSize >= 1 &&
        targetSetSize <= 200
      ) {
        adminSetRules.targetSetSize = Math.round(targetSetSize);
      }

      if (typeof lockSetSize === "boolean") {
        adminSetRules.lockSetSize = lockSetSize;
      }

      if (
        typeof nextGlobalStartId === "string" &&
        /^[A-Za-z]\d{2,4}$/.test(nextGlobalStartId.trim())
      ) {
        adminSetRules.nextGlobalStartId = nextGlobalStartId
          .trim()
          .toUpperCase();
        for (const [cid, cfg] of chatConfigs.entries()) {
          chatConfigs.set(cid, {
            ...cfg,
            startId: adminSetRules.nextGlobalStartId,
          });
        }
      }

      if (action === "clear-accumulator" && chatId) {
        chatAccumulators.delete(String(chatId).trim());
      } else if (action === "flush-accumulator" && chatId) {
        const acc = chatAccumulators.get(String(chatId).trim());
        if (acc && acc.questions.length > 0) {
          chatAccumulators.delete(String(chatId).trim());
          const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
          if (botToken && botToken !== "MY_TELEGRAM_BOT_TOKEN") {
            await finalizeAndSendTelegramBundle({
              botToken,
              chatId: acc.chatId,
              senderName: `Chat ${acc.chatId}`,
              questions: acc.questions,
              svgs: acc.svgs,
              topic: acc.topic,
              difficultyMode: acc.difficultyMode,
              usedProvider: acc.usedProvider,
            });
          } else {
            await createAndStoreArchiveBundle({
              questions: acc.questions,
              svgs: acc.svgs,
              topic: acc.topic,
              difficultyMode: acc.difficultyMode,
              source: "telegram",
              chatId: acc.chatId,
            });
          }
        }
      }

      saveArchivesToDisk();

      const accumulators = Array.from(chatAccumulators.values()).map((acc) => {
        const ids = getUniqueQuestionIds(acc.questions);
        return {
          chatId: acc.chatId,
          topic: acc.topic,
          difficultyMode: acc.difficultyMode,
          setStartId: acc.setStartId,
          lastCollectedId: ids[ids.length - 1] || acc.setStartId,
          collectedCount: ids.length,
          targetSetSize: adminSetRules.targetSetSize,
          remainingNeeded: Math.max(
            0,
            adminSetRules.targetSetSize - ids.length
          ),
          svgCount: Object.keys(acc.svgs).length,
          uploadCount: acc.uploadCount,
          updatedAt: acc.updatedAt,
        };
      });

      res.json({
        ok: true,
        adminSetRules,
        accumulators,
        archives: generatedArchives.map(
          ({
            xlsxBase64: _x,
            zipBase64: _z,
            questions: _q,
            svgs: _s,
            ...meta
          }) => meta
        ),
      });
    } catch (error: unknown) {
      res.status(500).json({ error: formatCleanApiError(error) });
    }
  });

  // GET /api/archives — lists all archived .xlsx + .zip pairs (both files share identical base filename)
  app.get("/api/archives", (_req, res) => {
    res.json({
      adminSetRules,
      archives: generatedArchives.map(
        ({ xlsxBase64: _x, zipBase64: _z, questions: _q, svgs: _s, ...meta }) =>
          meta
      ),
    });
  });

  // GET /api/archives/:id — returns full archive payload (questions, svgs, xlsxBase64, zipBase64)
  app.get("/api/archives/:id", (req, res) => {
    const archive = generatedArchives.find((a) => a.id === req.params.id);
    if (!archive) {
      res.status(404).json({ error: "Generated archive bundle not found." });
      return;
    }
    res.json({ archive });
  });

  // POST /api/archives/save — archives a generated set from Web Studio and advances continuous Start Question_ID
  app.post("/api/archives/save", async (req, res) => {
    try {
      const { questions, svgs, topic, difficultyMode } = req.body as {
        questions: QuestionRow[];
        svgs: Record<string, string>;
        topic: ApprovedTopic;
        difficultyMode: DifficultyMode;
      };

      if (!Array.isArray(questions) || questions.length === 0) {
        res
          .status(400)
          .json({ error: "Cannot archive an empty question set." });
        return;
      }

      const { archive, nextStartId } = await createAndStoreArchiveBundle({
        questions,
        svgs: svgs || {},
        topic: matchApprovedTopicFuzzy(topic) || "Kinematics",
        difficultyMode: difficultyMode || "Easy",
        source: "studio",
      });

      res.json({
        ok: true,
        archive: {
          id: archive.id,
          baseName: archive.baseName,
          xlsxFilename: archive.xlsxFilename,
          zipFilename: archive.zipFilename,
          topic: archive.topic,
          difficultyMode: archive.difficultyMode,
          startId: archive.startId,
          endId: archive.endId,
          uniqueQuestionCount: archive.uniqueQuestionCount,
          svgCount: archive.svgCount,
          createdAt: archive.createdAt,
          source: archive.source,
        },
        nextStartId,
        adminSetRules,
      });
    } catch (error: unknown) {
      res.status(500).json({ error: formatCleanApiError(error) });
    }
  });

  // DELETE /api/archives/:id — deletes a generated archive entry
  app.delete("/api/archives/:id", (req, res) => {
    const idx = generatedArchives.findIndex((a) => a.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: "Archive entry not found." });
      return;
    }
    generatedArchives.splice(idx, 1);
    saveArchivesToDisk();
    res.json({ ok: true });
  });

  // POST /api/telegram/send-bundle — pushes generated <BaseName>.xlsx and matching <BaseName>.zip back to Telegram chat
  app.post("/api/telegram/send-bundle", async (req, res) => {
    try {
      const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
      if (!botToken || botToken === "MY_TELEGRAM_BOT_TOKEN") {
        res.status(400).json({
          error: "TELEGRAM_BOT_TOKEN is not set in Settings > Secrets.",
        });
        return;
      }

      const {
        chatId,
        xlsxFilename,
        zipFilename,
        xlsxBase64,
        zipBase64,
        summaryText,
      } = req.body as {
        chatId: string;
        xlsxFilename: string;
        zipFilename?: string;
        xlsxBase64: string;
        zipBase64?: string;
        summaryText?: string;
      };

      if (!chatId || !/^-?\d+$/.test(String(chatId).trim())) {
        res
          .status(400)
          .json({ error: "Valid numeric Telegram chatId required." });
        return;
      }
      if (!isAllowedTelegramChat(String(chatId).trim())) {
        res.status(403).json({ error: "Chat ID not permitted by allowlist." });
        return;
      }
      if (!xlsxFilename || !xlsxBase64) {
        res.status(400).json({ error: "Missing workbook file payload." });
        return;
      }

      const safeXlsxName = path
        .basename(xlsxFilename)
        .replace(/[^a-zA-Z0-9_.-]/g, "_");
      const matchingZipName = zipFilename
        ? path.basename(zipFilename).replace(/[^a-zA-Z0-9_.-]/g, "_")
        : safeXlsxName.replace(/\.xlsx$/i, ".zip");

      await sendTelegramDocumentBuffer(
        botToken,
        String(chatId).trim(),
        safeXlsxName,
        Buffer.from(xlsxBase64, "base64"),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        summaryText || `Generated ${safeXlsxName}`
      );

      if (zipBase64) {
        await sendTelegramDocumentBuffer(
          botToken,
          String(chatId).trim(),
          matchingZipName,
          Buffer.from(zipBase64, "base64"),
          "application/zip",
          `Matching diagram bundle (${matchingZipName})`
        );
      }

      res.json({ ok: true });
    } catch (error: unknown) {
      res.status(500).json({ error: formatCleanApiError(error) });
    }
  });

  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    process.env.DISABLE_HMR = "true";
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, watch: null },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distPath, "index.html"));
      });
    }
  }

  // Dev server MUST listen on port 3000 (process.env.PORT may be 8080 for the outer container proxy)
  const port = isProd ? Number(process.env.PORT) || 3000 : 3000;
  app.listen(port, "0.0.0.0", () => {
    console.log(`Server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
