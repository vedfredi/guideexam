import crypto from "crypto";
import dotenv from "dotenv";
import express from "express";
import fs from "fs";
import JSZip from "jszip";
import path from "path";
import { fileURLToPath } from "url";
import * as XLSX from "xlsx";
import {
  type GenerateContentParameters,
  type GenerateContentResponse,
  GoogleGenAI,
  ThinkingLevel,
  Type,
} from "@google/genai";
import {
  APPROVED_TOPICS,
  type ApprovedTopic,
  type DifficultyLevel,
  type DifficultyMode,
  EXCEL_HEADERS,
  getSubjectForTopic,
  MATHEMATICS_TOPIC_CODES,
  type QuestionRow,
} from "./src/data/physicsPresets.ts";
import {
  type ActivityLogAction,
  authenticateUser,
  type ChapterIssueRequest,
  claimFirstRunAdmin,
  clearActivityLogs,
  createBulkTopicAssignments,
  createContributorUser,
  createIssueRequest,
  createTopicAssignment,
  deleteContributorUser,
  getActiveAssignedTopicsForUser,
  getPortalSettings,
  getUserById,
  getUserByTelegramChatId,
  hasEnvAdminPasscode,
  issueSessionToken,
  type IssueType,
  linkTelegramByCode,
  listActivityLogs,
  listAllUsers,
  listAssignments,
  listIssueRequests,
  markAssignmentCompleted,
  needsFirstRunAdminSetup,
  recordActivityLog,
  removeAssignmentByAdmin,
  removeAssignmentForUser,
  reopenAssignmentByAdmin,
  resolveIssueRequest,
  revokeSessionToken,
  type SafePortalUser,
  syncStoreFromDiskIfChanged,
  type TopicAssignment,
  updatePortalSettings,
  updateUserDetails,
  verifySessionToken,
} from "./server/rbacStore.ts";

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
  createdByUserId?: string;
  createdByUsername?: string;
  createdByName?: string;
  assignmentId?: string;
  sharedWithAdmin?: boolean;
  sharedAt?: string;
}

interface WorkspaceDraftEntry {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  assignmentId?: string;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  startId: string;
  endId: string;
  uniqueQuestionCount: number;
  targetSetSize: number;
  svgCount: number;
  questions: QuestionRow[];
  svgs: Record<string, string>;
  updatedAt: string;
}

const dataDir = path.resolve(process.env.DATA_DIR?.trim() || __dirname);
try {
  fs.mkdirSync(dataDir, { recursive: true });
} catch {
  // non-fatal directory creation failure
}

const ARCHIVES_DISK_PATH = path.join(dataDir, ".generated_archives.json");
const WORKSPACE_DRAFTS_DISK_PATH = path.join(dataDir, ".workspace_drafts.json");
const MAX_GENERATED_ARCHIVES = 50;
const MAX_WORKSPACE_DRAFTS = 60;

// In-memory bounded Telegram inbox, Admin Set Rules, Accumulators, Workspace Drafts & Generated Archives
const telegramInbox: TelegramInboxItem[] = [];
const chatConfigs = new Map<string, ChatTargetConfig>();
const chatAccumulators = new Map<string, ActiveSetAccumulator>();
const generatedArchives: GeneratedArchiveBundle[] = [];
const workspaceDrafts: WorkspaceDraftEntry[] = [];
const processedUpdateIds = new Set<number>();
const runtimeAllowedTeam = new Map<string, TeamMemberEntry>();

const adminSetRules: AdminSetRules = {
  targetSetSize: 20,
  lockSetSize: true,
  nextGlobalStartId: "Q001",
};

let lastArchivesMtimeMs = 0;
let lastDraftsMtimeMs = 0;

function loadArchivesFromDisk(): void {
  try {
    if (fs.existsSync(ARCHIVES_DISK_PATH)) {
      const stat = fs.statSync(ARCHIVES_DISK_PATH);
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
      lastArchivesMtimeMs = stat.mtimeMs;
    }
  } catch (err: unknown) {
    console.error("[server] Failed loading archives from disk:", err);
  }
}

function syncArchivesFromDiskIfChanged(): void {
  try {
    if (!fs.existsSync(ARCHIVES_DISK_PATH)) return;
    const stat = fs.statSync(ARCHIVES_DISK_PATH);
    if (stat.mtimeMs > lastArchivesMtimeMs) {
      loadArchivesFromDisk();
    }
  } catch {
    // non-fatal stat error
  }
}

function saveArchivesToDisk(): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const serialized = JSON.stringify(
      {
        adminSetRules,
        archives: generatedArchives.slice(0, MAX_GENERATED_ARCHIVES),
      },
      null,
      2
    );
    const tmpPath = `${ARCHIVES_DISK_PATH}.tmp.${process.pid}`;
    try {
      fs.writeFileSync(tmpPath, serialized, "utf8");
      fs.renameSync(tmpPath, ARCHIVES_DISK_PATH);
    } catch {
      fs.writeFileSync(ARCHIVES_DISK_PATH, serialized, "utf8");
    }
    try {
      lastArchivesMtimeMs = fs.statSync(ARCHIVES_DISK_PATH).mtimeMs;
    } catch {
      // ignore stat failure
    }
  } catch (err: unknown) {
    console.error("[server] Failed saving archives to disk:", err);
  }
}

function loadWorkspaceDraftsFromDisk(): void {
  try {
    if (!fs.existsSync(WORKSPACE_DRAFTS_DISK_PATH)) return;
    const stat = fs.statSync(WORKSPACE_DRAFTS_DISK_PATH);
    const raw = fs.readFileSync(WORKSPACE_DRAFTS_DISK_PATH, "utf8");
    const parsed = JSON.parse(raw) as { drafts?: WorkspaceDraftEntry[] };
    if (Array.isArray(parsed.drafts)) {
      workspaceDrafts.splice(
        0,
        workspaceDrafts.length,
        ...parsed.drafts.slice(0, MAX_WORKSPACE_DRAFTS)
      );
    }
    lastDraftsMtimeMs = stat.mtimeMs;
  } catch (err: unknown) {
    console.error("[server] Failed loading workspace drafts from disk:", err);
  }
}

function syncWorkspaceDraftsFromDiskIfChanged(): void {
  try {
    if (!fs.existsSync(WORKSPACE_DRAFTS_DISK_PATH)) return;
    const stat = fs.statSync(WORKSPACE_DRAFTS_DISK_PATH);
    if (stat.mtimeMs > lastDraftsMtimeMs) {
      loadWorkspaceDraftsFromDisk();
    }
  } catch {
    // non-fatal stat error
  }
}

function saveWorkspaceDraftsToDisk(): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const serialized = JSON.stringify(
      { drafts: workspaceDrafts.slice(0, MAX_WORKSPACE_DRAFTS) },
      null,
      2
    );
    const tmpPath = `${WORKSPACE_DRAFTS_DISK_PATH}.tmp.${process.pid}`;
    try {
      fs.writeFileSync(tmpPath, serialized, "utf8");
      fs.renameSync(tmpPath, WORKSPACE_DRAFTS_DISK_PATH);
    } catch {
      fs.writeFileSync(WORKSPACE_DRAFTS_DISK_PATH, serialized, "utf8");
    }
    try {
      lastDraftsMtimeMs = fs.statSync(WORKSPACE_DRAFTS_DISK_PATH).mtimeMs;
    } catch {
      // ignore stat failure
    }
  } catch (err: unknown) {
    console.error("[server] Failed saving workspace drafts to disk:", err);
  }
}

function clearWorkspaceDraftForUser(
  userId: string,
  assignmentId?: string,
  topic?: ApprovedTopic
): void {
  syncWorkspaceDraftsFromDiskIfChanged();
  const before = workspaceDrafts.length;
  for (let i = workspaceDrafts.length - 1; i >= 0; i--) {
    const d = workspaceDrafts[i];
    if (d.userId !== userId) continue;
    if (assignmentId && d.assignmentId === assignmentId) {
      workspaceDrafts.splice(i, 1);
    } else if (topic && d.topic === topic) {
      workspaceDrafts.splice(i, 1);
    }
  }
  if (workspaceDrafts.length !== before) {
    saveWorkspaceDraftsToDisk();
  }
}

loadArchivesFromDisk();
loadWorkspaceDraftsFromDisk();

let teamRestrictEnabled = Boolean(
  process.env.TELEGRAM_ALLOWED_CHAT_IDS?.trim()
);
let lastTelegramUpdateId = 0;
let isPollingInProgress = false;
let webhookClearedForPolling = false;
let lastPollAt: string | null = null;
let detectedBotUsername = "";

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
  // Match official Mathematics work-order codes like MA-MCQ-01..MA-MCQ-14 (with optional E/M/H/X suffix)
  for (const [mathTopic, code] of Object.entries(MATHEMATICS_TOPIC_CODES)) {
    if (lower.includes(code.toLowerCase())) {
      return mathTopic as ApprovedTopic;
    }
  }
  // Mathematics fuzzy keywords
  if (
    lower.includes("sets") ||
    lower.includes("relation") ||
    lower.includes("function")
  ) {
    return "Sets, Relations and Functions";
  }
  if (lower.includes("complex") || lower.includes("quadratic")) {
    return "Complex Numbers and Quadratic Equations";
  }
  if (
    lower.includes("matrix") ||
    lower.includes("matrices") ||
    lower.includes("determinant")
  ) {
    return "Matrices and Determinants";
  }
  if (
    lower.includes("permutation") ||
    lower.includes("combination") ||
    lower.includes("p&c") ||
    lower.includes("pnc")
  ) {
    return "Permutations and Combinations";
  }
  if (lower.includes("binomial")) {
    return "Binomial Theorem and its Simple Applications";
  }
  if (
    lower.includes("sequence") ||
    lower.includes("series") ||
    lower.includes("progression")
  ) {
    return "Sequence and Series";
  }
  if (
    lower.includes("limit") ||
    lower.includes("continuity") ||
    lower.includes("differentiab") ||
    lower.includes("derivative")
  ) {
    return "Limit, Continuity and Differentiability";
  }
  if (lower.includes("integral") || lower.includes("integration")) {
    return "Integral Calculus";
  }
  if (lower.includes("differential eq")) {
    return "Differential Equations";
  }
  if (
    lower.includes("coordinate") ||
    lower.includes("straight line") ||
    lower.includes("circle") ||
    lower.includes("conic") ||
    lower.includes("parabola") ||
    lower.includes("ellipse") ||
    lower.includes("hyperbola")
  ) {
    return "Coordinate Geometry";
  }
  if (
    lower.includes("three dimensional") ||
    lower.includes("3d geometry") ||
    lower.includes("3-d")
  ) {
    return "Three Dimensional Geometry";
  }
  if (lower.includes("vector algebra") || lower.includes("vectors")) {
    return "Vector Algebra";
  }
  if (lower.includes("statistic") || lower.includes("probabilit")) {
    return "Statistics and Probability";
  }
  if (lower.includes("trigonometr")) {
    return "Trigonometry";
  }
  // Physics fuzzy keywords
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

function normalizeEnvValue(rawValue?: string): string {
  let raw = (rawValue || "").trim();
  if (
    raw.length >= 2 &&
    ((raw.startsWith('"') && raw.endsWith('"')) ||
      (raw.startsWith("'") && raw.endsWith("'")))
  ) {
    raw = raw.slice(1, -1).trim();
  }
  return raw;
}

function isPlaceholderEnvValue(rawValue?: string): boolean {
  const val = normalizeEnvValue(rawValue);
  if (!val) return true;
  const upper = val.toUpperCase();
  return (
    upper.startsWith("MY_") ||
    upper.startsWith("YOUR_") ||
    upper.startsWith("PLACEHOLDER") ||
    upper === "CHANGE_ME" ||
    upper === "REPLACE_ME"
  );
}

function getConfiguredAppUrl(): string {
  const raw = normalizeEnvValue(process.env.APP_URL).replace(/\/+$/, "");
  if (!raw || isPlaceholderEnvValue(raw)) return "";
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return raw;
    }
  } catch {
    return "";
  }
  return "";
}

function hasGeminiKey(): boolean {
  return !isPlaceholderEnvValue(process.env.GEMINI_API_KEY);
}

function hasOpenAiKey(): boolean {
  return !isPlaceholderEnvValue(process.env.OPENAI_API_KEY);
}

function hasTelegramToken(): boolean {
  return !isPlaceholderEnvValue(process.env.TELEGRAM_BOT_TOKEN);
}

function getAiClient(): GoogleGenAI {
  const apiKey = normalizeEnvValue(process.env.GEMINI_API_KEY);
  if (isPlaceholderEnvValue(apiKey)) {
    throw new Error(
      "GEMINI_API_KEY is not configured or still set to a placeholder. Add a valid key in Settings > Secrets."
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

function safeParseJsonObject(raw: string): Record<string, unknown> {
  const trimmed = (raw || "").trim();
  if (!trimmed) return {};
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  try {
    const parsed = JSON.parse(unfenced);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    const firstBrace = unfenced.indexOf("{");
    const lastBrace = unfenced.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        const sliced = unfenced.slice(firstBrace, lastBrace + 1);
        const parsed = JSON.parse(sliced);
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch {
        // fall through
      }
    }
    throw new Error(
      "AI response was cut off or returned malformed JSON. Please retry or split the PDF into smaller batches."
    );
  }
}

async function generateContentWithRetry(
  ai: GoogleGenAI,
  params: Omit<GenerateContentParameters, "model">,
  options?: { preferredThinking?: ThinkingLevel }
): Promise<GenerateContentResponse> {
  const primaryThinking = options?.preferredThinking ?? ThinkingLevel.LOW;
  const attempts: Array<{ model: string; thinking?: ThinkingLevel }> =
    primaryThinking === ThinkingLevel.HIGH
      ? [
          { model: "gemini-4-hydrogen", thinking: ThinkingLevel.HIGH },
          { model: "gemini-4-hydrogen", thinking: ThinkingLevel.MEDIUM },
          { model: "gemini-4-hydrogen", thinking: ThinkingLevel.LOW },
          { model: "gemini-3.1-flash-lite" },
        ]
      : [
          { model: "gemini-4-hydrogen", thinking: primaryThinking },
          { model: "gemini-4-hydrogen", thinking: ThinkingLevel.LOW },
          { model: "gemini-3.1-flash-lite" },
          { model: "gemini-4-hydrogen" },
        ];

  let lastError: unknown = null;

  for (let i = 0; i < attempts.length; i++) {
    const { model, thinking } = attempts[i];
    try {
      const config = {
        ...params.config,
        ...(thinking
          ? { thinkingConfig: { thinkingLevel: thinking } }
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
  jsonShapeHint?: string;
}): Promise<Record<string, unknown>> {
  const apiKey = normalizeEnvValue(process.env.OPENAI_API_KEY);
  if (isPlaceholderEnvValue(apiKey)) {
    throw new Error(
      "OPENAI_API_KEY is not configured or still set to a placeholder. Add OPENAI_API_KEY in Settings > Secrets."
    );
  }

  const shapeHint =
    args.jsonShapeHint ||
    'Return strictly a JSON object matching {"detectedTopic": "...", "questions": [...], "diagramSpecs": [{"filename": "...", "description": "..."}]}. Each question object MUST list Explanation BEFORE Correct_Ans so you compute the solution first, containing: Question_ID, Difficulty, Language, Question, Option_A, Option_B, Option_C, Option_D, Explanation, Correct_Ans, Image_File, OptA_Image_File, OptB_Image_File, OptC_Image_File, OptD_Image_File, Explanation_Image_File, sourceRef, formulaNote.';

  const userContent: Array<Record<string, unknown>> = [
    {
      type: "text",
      text: `${args.userPrompt}\n\n${shapeHint}`,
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
      max_tokens: 16384,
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
  return safeParseJsonObject(content);
}

async function callOpenAiGenerateSvg(args: {
  filename: string;
  prompt: string;
  questionContext?: string;
}): Promise<{ svgXml: string }> {
  const apiKey = normalizeEnvValue(process.env.OPENAI_API_KEY);
  if (isPlaceholderEnvValue(apiKey)) {
    throw new Error(
      "OPENAI_API_KEY is not configured or still set to a placeholder. Add OPENAI_API_KEY in Settings > Secrets."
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
            'You are a technical JEE Main Physics & Mathematics SVG illustrator. Return strictly JSON: {"svgXml": "<svg ...>...</svg>"} with valid standalone SVG XML, soft card gradient backdrop, accurate technical/mathematical symbols (axes, graphs, conics, shaded regions, vectors, Venn diagrams, circuits, rays, blocks), and zero overlapping text.',
        },
        {
          role: "user",
          content: `Generate a publication-grade standalone SVG diagram for "${
            args.filename
          }". Context: ${
            args.questionContext || "JEE Main Physics / Mathematics"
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

interface DiagramSpecItem {
  filename: string;
  description: string;
  questionContext?: string;
}

function normalizeQuestionStemKey(q: Partial<QuestionRow>): string {
  const stem = String(q.Question || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u097f]+/g, "")
    .slice(0, 90);
  const lang = q.Language === "hi" ? "hi" : "en";
  return `${lang}:${stem}`;
}

async function generateSvgsInBatches(args: {
  specs: DiagramSpecItem[];
  files: Array<{ base64: string; mimeType: string; name?: string }>;
  provider: "gemini" | "openai";
}): Promise<Array<{ filename: string; svgXml: string }>> {
  if (args.specs.length === 0) return [];

  const BATCH_SIZE = 5;
  const batches: DiagramSpecItem[][] = [];
  for (let i = 0; i < args.specs.length; i += BATCH_SIZE) {
    batches.push(args.specs.slice(i, i + BATCH_SIZE));
  }

  const runBatch = async (
    batch: DiagramSpecItem[]
  ): Promise<Array<{ filename: string; svgXml: string }>> => {
    const specListText = batch
      .map(
        (s, idx) =>
          `${idx + 1}. Filename: "${s.filename}"\n   Figure description: ${
            s.description
          }${s.questionContext ? `\n   Question context: ${s.questionContext}` : ""}`
      )
      .join("\n\n");

    const svgSystemPrompt = `You are a technical JEE Main Physics & Mathematics SVG illustrator.
Generate clean, accurate, publication-grade standalone SVG diagrams matching the uploaded document figures and descriptions.
Requirements for EVERY SVG:
- Valid standalone XML: <svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 380 220' width='380' height='220'>...</svg>
- Soft shaded card backdrop (#ffffff to #f8fafc gradient, rounded rect rx='10', stroke='#cbd5e1') with unique namespaced IDs per filename inside <defs>
- Accurate Physics & Mathematics graphics (coordinate axes with arrowheads, function curves, conics, shaded integration areas, geometric triangles/circles, 3D vectors/planes, Venn diagrams, probability trees, resistors, capacitors, inductors, batteries, vectors, rays, lenses, blocks, pulleys)
- Crisp readable labels with ZERO overlapping text and ZERO disconnected lines/wires.`;

    const svgUserPrompt = `Generate standalone SVG diagrams for ONLY these ${batch.length} diagram(s):\n\n${specListText}`;

    const runGeminiBatch = async () => {
      const ai = getAiClient();
      const parts: Array<
        | { text: string }
        | { inlineData: { mimeType: string; data: string } }
      > = [];
      for (const f of args.files) {
        parts.push({ inlineData: { mimeType: f.mimeType, data: f.base64 } });
      }
      parts.push({ text: svgUserPrompt });

      const response = await generateContentWithRetry(
        ai,
        {
          contents: { parts },
          config: {
            systemInstruction: svgSystemPrompt,
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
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
              required: ["svgs"],
            },
          },
        },
        { preferredThinking: ThinkingLevel.LOW }
      );
      const parsed = safeParseJsonObject(response.text ?? "{}");
      return Array.isArray(parsed.svgs)
        ? (parsed.svgs as Array<{ filename: string; svgXml: string }>)
        : [];
    };

    const runOpenAiBatch = async () => {
      const parsed = await callOpenAiExtract({
        systemInstruction: svgSystemPrompt,
        userPrompt: svgUserPrompt,
        files: args.files,
        jsonShapeHint:
          'Return strictly JSON: {"svgs": [{"filename": "...", "svgXml": "<svg ...>...</svg>"}]}',
      });
      return Array.isArray(parsed.svgs)
        ? (parsed.svgs as Array<{ filename: string; svgXml: string }>)
        : [];
    };

    try {
      if (args.provider === "openai") {
        return await runOpenAiBatch();
      }
      return await runGeminiBatch();
    } catch {
      // Fallback to alternate provider if configured; never crash question extraction if an SVG batch fails
      try {
        if (args.provider === "gemini" && hasOpenAiKey()) {
          return await runOpenAiBatch();
        }
        if (args.provider === "openai" && hasGeminiKey()) {
          return await runGeminiBatch();
        }
      } catch {
        // ignore secondary SVG batch error
      }
      return [];
    }
  };

  // Run up to 3 SVG batches concurrently so 20-diagram PDFs finish quickly without hitting rate limits
  const allSvgs: Array<{ filename: string; svgXml: string }> = [];
  const CONCURRENCY = 3;
  for (let i = 0; i < batches.length; i += CONCURRENCY) {
    const chunk = batches.slice(i, i + CONCURRENCY);
    const results = await Promise.all(chunk.map((b) => runBatch(b)));
    for (const r of results) {
      for (const item of r) {
        if (item?.filename && item?.svgXml) {
          allSvgs.push(item);
        }
      }
    }
  }
  return allSvgs;
}

const UNICODE_SUP_MAP: Record<string, string> = {
  "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4",
  "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9",
  "⁺": "+", "⁻": "-", "⁼": "=", "⁽": "(", "⁾": ")",
  "ⁿ": "n", "ⁱ": "i", "ʲ": "j", "ᵏ": "k", "ᵐ": "m",
  "ʳ": "r", "ᵗ": "t", "ˣ": "x", "ʸ": "y",
};

const UNICODE_SUB_MAP: Record<string, string> = {
  "₀": "0", "₁": "1", "₂": "2", "₃": "3", "₄": "4",
  "₅": "5", "₆": "6", "₇": "7", "₈": "8", "₉": "9",
  "₊": "+", "₋": "-", "₌": "=", "₍": "(", "₎": ")",
  "ₐ": "a", "ₑ": "e", "ₒ": "o", "ₓ": "x", "ᵢ": "i",
  "ᵣ": "r", "ⱼ": "j", "ₖ": "k", "ₙ": "n", "ₘ": "m",
};

const SUP_CLASS = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱʲᵏᵐʳᵗˣʸ";
const SUB_CLASS = "₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₒₓᵢᵣⱼₖₙₘ";

function decodeUnicodeMap(str: string, map: Record<string, string>): string {
  return Array.from(str)
    .map((ch) => map[ch] ?? ch)
    .join("");
}

function cleanInsideLatexMath(mathBody: string): string {
  let s = mathBody;
  // Fix accidental double-escaped LaTeX commands from JSON output (keep matrix \\ row breaks intact)
  s = s.replace(
    /\\\\(frac|dfrac|tfrac|sqrt|sum|prod|int|iint|oint|binom|left|right|cdot|times|div|pm|mp|ge|geq|le|leq|neq|ne|approx|equiv|propto|in|notin|subset|subseteq|cup|cap|mathbb|mathrm|mathcal|text|textbf|alpha|beta|gamma|Gamma|delta|Delta|epsilon|varepsilon|zeta|eta|theta|Theta|iota|kappa|lambda|Lambda|mu|nu|xi|pi|Pi|rho|sigma|Sigma|tau|phi|Phi|varphi|chi|psi|Psi|omega|Omega|infty|dots|cdots|ldots|lim|to|rightarrow|Rightarrow|leftarrow|Leftarrow|leftrightarrow|Leftrightarrow|vec|hat|bar|overline|underline|sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|log|ln|exp|deg|angle|triangle|perp|parallel)\b/g,
    "\\$1"
  );
  // Convert Unicode superscripts inside math to ^{...}
  s = s.replace(
    new RegExp(`([${SUP_CLASS}]+)`, "g"),
    (_, run: string) => {
      const dec = decodeUnicodeMap(run, UNICODE_SUP_MAP);
      return dec.length === 1 ? `^${dec}` : `^{${dec}}`;
    }
  );
  // Convert Unicode subscripts inside math to _{...}
  s = s.replace(
    new RegExp(`([${SUB_CLASS}]+)`, "g"),
    (_, run: string) => {
      const dec = decodeUnicodeMap(run, UNICODE_SUB_MAP);
      return dec.length === 1 ? `_${dec}` : `_{${dec}}`;
    }
  );
  // Convert stray Unicode math symbols inside $...$ to clean KaTeX LaTeX
  s = s
    .replace(/−/g, "-")
    .replace(/≥/g, " \\ge ")
    .replace(/≤/g, " \\le ")
    .replace(/≠/g, " \\neq ")
    .replace(/≈/g, " \\approx ")
    .replace(/±/g, " \\pm ")
    .replace(/×/g, " \\times ")
    .replace(/÷/g, " \\div ")
    .replace(/·/g, " \\cdot ")
    .replace(/∈/g, " \\in ")
    .replace(/∉/g, " \\notin ")
    .replace(/∞/g, "\\infty")
    .replace(/∑/g, "\\sum")
    .replace(/∏/g, "\\prod")
    .replace(/∫/g, "\\int")
    .replace(/√\(([^)]+)\)/g, "\\sqrt{$1}")
    .replace(/√([0-9A-Za-z]+)/g, "\\sqrt{$1}")
    .replace(/α/g, "\\alpha")
    .replace(/β/g, "\\beta")
    .replace(/γ/g, "\\gamma")
    .replace(/δ/g, "\\delta")
    .replace(/Δ/g, "\\Delta")
    .replace(/θ/g, "\\theta")
    .replace(/λ/g, "\\lambda")
    .replace(/μ/g, "\\mu")
    .replace(/π/g, "\\pi")
    .replace(/σ/g, "\\sigma")
    .replace(/ω/g, "\\omega")
    .replace(/Ω/g, "\\Omega")
    .replace(/°/g, "^\\circ");
  return s.replace(/\s{2,}/g, " ").trim();
}

function normalizeLatexMathText(raw: string): string {
  let text = String(raw || "").replace(/\r\n?/g, "\n");
  if (!text.trim()) return "";

  // Standardize \( ... \) and \[ ... \] to inline $...$ (single-dollar KaTeX format for GuideExam)
  text = text
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, inner: string) => `$${cleanInsideLatexMath(inner)}$`)
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, inner: string) => `$${cleanInsideLatexMath(inner)}$`);

  // Process existing $...$ / $$...$$ segments vs plain text segments safely
  const parts = text.split(/(\$\$[\s\S]*?\$\$|\$[^$\n]+?\$)/g);
  const rebuilt = parts.map((segment) => {
    if (segment.startsWith("$$") && segment.endsWith("$$") && segment.length > 4) {
      return `$${cleanInsideLatexMath(segment.slice(2, -2))}$`;
    }
    if (segment.startsWith("$") && segment.endsWith("$") && segment.length > 2) {
      return `$${cleanInsideLatexMath(segment.slice(1, -1))}$`;
    }

    // Plain text segment outside $...$: repair any stray Unicode superscript/subscript tokens
    let plain = segment;
    // e.g. ¹⁸C_{r-2} or ¹⁸C₁₃ or ⁿCᵣ
    plain = plain.replace(
      new RegExp(`([${SUP_CLASS}]+)([CP])(?:_\\{([^}]+)\\}|_([A-Za-z0-9+-]+)|([${SUB_CLASS}]+))`, "g"),
      (_, sup: string, letter: string, subBrace?: string, subAscii?: string, subUni?: string) => {
        const nVal = decodeUnicodeMap(sup, UNICODE_SUP_MAP);
        const rVal = subBrace || subAscii || (subUni ? decodeUnicodeMap(subUni, UNICODE_SUB_MAP) : "");
        return `\${}^{${nVal}}${letter}_{${rVal}}\$`;
      }
    );
    // e.g. x⁷, 2⁵⁰, a₁, a₁², (5+x)⁴
    plain = plain.replace(
      new RegExp(`([A-Za-z0-9)])([${SUB_CLASS}]+)?([${SUP_CLASS}]+)`, "g"),
      (_, base: string, subUni?: string, supUni?: string) => {
        const subPart = subUni ? `_{${decodeUnicodeMap(subUni, UNICODE_SUB_MAP)}}` : "";
        const supDec = supUni ? decodeUnicodeMap(supUni, UNICODE_SUP_MAP) : "";
        const supPart = supDec ? (supDec.length === 1 ? `^${supDec}` : `^{${supDec}}`) : "";
        return `$${base}${subPart}${supPart}$`;
      }
    );
    plain = plain.replace(
      new RegExp(`([A-Za-z])([${SUB_CLASS}]+)`, "g"),
      (_, base: string, subUni: string) => {
        const subDec = decodeUnicodeMap(subUni, UNICODE_SUB_MAP);
        return `$${base}${subDec.length === 1 ? `_${subDec}` : `_{${subDec}}`}$`;
      }
    );
    // Stray √2 or √(x³-1) outside $...$
    plain = plain.replace(/√\(([^)]+)\)/g, (_, inner: string) => `$\\sqrt{${cleanInsideLatexMath(inner)}}$`);
    plain = plain.replace(/√(\d+|[A-Za-z])/g, (_, inner: string) => `$\\sqrt{${inner}}$`);
    return plain;
  });

  return rebuilt.join("");
}

function normalizeSpecialQuestionFormat(rawQuestion: string): string {
  let text = normalizeLatexMathText(String(rawQuestion || ""))
    .replace(/\r\n?/g, "\n")
    .replace(/\t+/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \u00A0]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (!text) return "";

  // 1. Assertion (A) / Reason (R) — strictly separate lines & exact labels
  const hasAssertionReason =
    /(?:^|\s)Assertion\s*(?:\(\s*A\s*\))?\s*:/i.test(text) &&
    /(?:^|\s)Reason\s*(?:\(\s*R\s*\))?\s*:/i.test(text);
  if (hasAssertionReason) {
    text = text
      .replace(/Assertion\s*(?:\(\s*A\s*\))?\s*:\s*/gi, "Assertion (A): ")
      .replace(/Reason\s*(?:\(\s*R\s*\))?\s*:\s*/gi, "Reason (R): ")
      .replace(/([^\n])\s*(Assertion \(A\): )/g, "$1\n$2")
      .replace(/([^\n])\s*(Reason \(R\): )/g, "$1\n$2")
      .replace(
        /([^\n])\s*((?:In the light of the above statements|Choose the correct answer|Select the correct option)[^\n]*)/gi,
        "$1\n$2"
      );
  }

  // 2. Statement I / Statement II — strictly separate lines & exact labels
  const hasStatements =
    /(?:^|\s)Statement[\s\-]*(?:I(?!I)|1)\s*:/i.test(text) &&
    /(?:^|\s)Statement[\s\-]*(?:II|2)\s*:/i.test(text);
  if (hasStatements) {
    text = text
      .replace(/Statement[\s\-]*(?:II|2)\s*:\s*/gi, "Statement II: ")
      .replace(/Statement[\s\-]*(?:I(?!I)|1)\s*:\s*/gi, "Statement I: ")
      .replace(/([^\n])\s*(Statement I: )/g, "$1\n$2")
      .replace(/([^\n])\s*(Statement II: )/g, "$1\n$2")
      .replace(
        /([^\n])\s*((?:In the light of the above statements|Choose the correct answer|Select the correct option)[^\n]*)/gi,
        "$1\n$2"
      );
  }

  // 3. Match the following (List-I / List-II) — guarantee valid Markdown table with |---|---|
  if (/\|\s*(?:List[\s\-]*I|Column[\s\-]*I)\s*\|\s*(?:List[\s\-]*II|Column[\s\-]*II)\s*\|/i.test(text)) {
    // Ensure table header starts on its own line
    text = text.replace(
      /([^\n])\s*(\|\s*(?:List[\s\-]*I|Column[\s\-]*I)\s*\|\s*(?:List[\s\-]*II|Column[\s\-]*II)\s*\|)/gi,
      "$1\n$2"
    );
    // Ensure trailing prompt starts on its own line after last pipe
    text = text.replace(
      /(\|)\s*((?:Choose the correct answer|Select the correct|Match the correct)[^\n]*)/gi,
      "$1\n$2"
    );

    const rawLines = text.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
    const fixedLines: string[] = [];
    for (let i = 0; i < rawLines.length; i++) {
      let line = rawLines[i];
      const isHeader = /^\|\s*(?:List[\s\-]*I|Column[\s\-]*I)\s*\|\s*(?:List[\s\-]*II|Column[\s\-]*II)\s*\|$/i.test(line);
      if (isHeader) {
        // Standardize header to | List-I | List-II |
        line = "| List-I | List-II |";
        fixedLines.push(line);
        const nextLine = rawLines[i + 1] || "";
        const hasDivider = /^\|\s*:?-{2,}:?\s*\|\s*:?-{2,}:?\s*\|$/.test(nextLine);
        if (!hasDivider) {
          fixedLines.push("|---|---|");
        }
      } else {
        fixedLines.push(line);
      }
    }
    text = fixedLines.join("\n");
  }

  // 4. Bold emphasis words (NOT, EXCEPT, INCORRECT) in Question stem
  // Avoid double-wrapping existing **WORD** and avoid logic gates like "NOT gate"
  text = text.replace(
    /(?<!\*)\b(NOT(?!\s+gate\b)|EXCEPT|INCORRECT)\b(?!\*)/g,
    "**$1**"
  );

  return text
    .split("\n")
    .map((line) => line.replace(/[ \u00A0]+$/g, ""))
    .join("\n")
    .trim();
}

interface VerifiedAuditItem {
  Question_ID: string;
  cleanExplanation: string;
  formulaNote?: string;
  verifiedCorrectAns: "A" | "B" | "C" | "D";
  matchesExactOption: boolean;
  auditWarning?: string;
}

async function verifyExtractedQuestionsInBatches(args: {
  questions: Array<Partial<QuestionRow>>;
  course: string;
  subject: string;
  provider: AiProviderChoice;
}): Promise<{
  questions: Array<Partial<QuestionRow>>;
  updatedKeysCount: number;
  flaggedCount: number;
  usedProvider: "gemini" | "openai";
}> {
  const enRows = args.questions.filter(
    (q) => q && String(q.Question || "").trim() && q.Language !== "hi"
  );
  if (enRows.length === 0) {
    return {
      questions: args.questions,
      updatedKeysCount: 0,
      flaggedCount: 0,
      usedProvider: args.provider === "openai" ? "openai" : "gemini",
    };
  }

  const resolvedCourse = args.course || "JEE Main";
  const resolvedSubject = args.subject || "Physics";
  const verifierSystemInstruction = `You are a senior ${resolvedCourse} ${resolvedSubject} professor performing an independent, zero-tolerance answer-key and solution audit.
For EVERY question given to you:
1. INDEPENDENTLY SOLVE FROM FIRST PRINCIPLES BEFORE CHOOSING THE ANSWER:
   - Never copy the draft Correct_Ans blindly, NEVER guess randomly, and NEVER default to "A".
   - Carefully check EVERY physical law, mathematical step, unit conversion, sign convention, and significant-figure rule:
     * Significant figures: multiplication/division keeps the fewest significant figures from the input data (e.g., $6\\text{ cm}$ has 1 s.f. -> $2 \\times 10^2\\text{ cm}^3$).
     * Screw gauge / vernier caliper: positive zero error is SUBTRACTED; negative zero error is ADDED.
     * Error propagation: distinguish absolute error $\\Delta X$, relative error $\\frac{\\Delta X}{X}$, and percentage error $\\frac{\\Delta X}{X} \\times 100\\%$ (never mislabel $\\frac{\\Delta R_p}{R_p^2}$ as relative error).
     * Experiments: resonance tube first resonance $\\ell_1 + e = \\frac{\\lambda}{4}$ with end correction $e = 0.3d$ (subtract $0.3d$ to get $\\ell_1$); tuning fork held with one prong below the other vibrates along the tube axis; travelling microscope $n = \\frac{\\text{real depth}}{\\text{apparent depth}}$; convex lens $u$–$v$ curve intersects $u = v$ at $(2f, 2f)$; simple pendulum total time $t$ for $N$ oscillations is $t$, NOT period $T = t/N$; Searle's apparatus $\\frac{\\Delta Y}{Y} = 2\\frac{\\Delta d}{d} + \\frac{\\Delta l}{l}$ (plus any other measured terms).
     * Algebra, calculus, binomial theorem, limits, signs, and units.
2. WRITE \`cleanExplanation\` FIRST (STRICT PUBLICATION QUALITY):
   - Use strict KaTeX-compatible inline \`$...$\` LaTeX for EVERY equation, number with exponent, fraction, radical, symbol, and unit (ZERO Unicode superscripts/subscripts like \`²\`, \`³\`, \`¹⁸\`, \`₁\`, \`₂\`).
   - Output ONLY the clean, final, step-by-step derivation (3–6 concise lines) ending with the exact matching option letter.
   - STRICTLY PROHIBITED in \`cleanExplanation\`: any rough working, self-doubt, or scratchpad notes such as "Wait...", "Recalculating...", "Re-check", "Correction", "Let's check", "calculation error", or "based on specific context".
3. SET \`verifiedCorrectAns\` STRICTLY AFTER SOLVING:
   - Must be single uppercase "A", "B", "C", or "D" matching the EXACT option containing your final calculated answer.
4. FLAG SOURCE ERRORS HONESTLY:
   - If NONE of Option_A..Option_D matches your rigorously verified result (e.g. printed options have a typo/wrong value), OR if there is a clear sign/data contradiction between the Question stem and all 4 options (e.g. a stray minus sign in the question when all options are positive), set \`matchesExactOption\` to \`false\` and write a concise 1-sentence \`auditWarning\` stating the exact computed result and discrepancy.
   - If one of Option_A..Option_D cleanly matches your verified answer and the question has no contradiction, set \`matchesExactOption\` to \`true\` and \`auditWarning\` to \`""\`.`;

  const VERIFY_BATCH_SIZE = 5;
  const batches: Array<Array<Partial<QuestionRow>>> = [];
  for (let i = 0; i < enRows.length; i += VERIFY_BATCH_SIZE) {
    batches.push(enRows.slice(i, i + VERIFY_BATCH_SIZE));
  }

  let usedProvider: "gemini" | "openai" =
    args.provider === "openai" ? "openai" : "gemini";
  const auditByQid = new Map<string, VerifiedAuditItem>();

  const runSingleVerifyBatch = async (
    batch: Array<Partial<QuestionRow>>
  ): Promise<void> => {
    const payloadText = batch
      .map(
        (q) =>
          `[${q.Question_ID}]
Question: ${q.Question || ""}
Option_A: ${q.Option_A || ""}
Option_B: ${q.Option_B || ""}
Option_C: ${q.Option_C || ""}
Option_D: ${q.Option_D || ""}
Draft_Ans (DO NOT TRUST BLINDLY): ${q.Correct_Ans || ""}`
      )
      .join("\n\n---\n\n");

    const userPrompt = `Independently solve and verify every one of these ${batch.length} ${resolvedCourse} ${resolvedSubject} questions from first principles. Output clean LaTeX explanations (no rough working) BEFORE verifiedCorrectAns:\n\n${payloadText}`;

    const runGeminiBatch = async () => {
      const ai = getAiClient();
      const response = await generateContentWithRetry(
        ai,
        {
          contents: userPrompt,
          config: {
            systemInstruction: verifierSystemInstruction,
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                verifications: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      Question_ID: { type: Type.STRING },
                      cleanExplanation: { type: Type.STRING },
                      formulaNote: { type: Type.STRING },
                      verifiedCorrectAns: { type: Type.STRING },
                      matchesExactOption: { type: Type.BOOLEAN },
                      auditWarning: { type: Type.STRING },
                    },
                    propertyOrdering: [
                      "Question_ID",
                      "cleanExplanation",
                      "formulaNote",
                      "verifiedCorrectAns",
                      "matchesExactOption",
                      "auditWarning",
                    ],
                    required: [
                      "Question_ID",
                      "cleanExplanation",
                      "verifiedCorrectAns",
                      "matchesExactOption",
                    ],
                  },
                },
              },
              required: ["verifications"],
            },
          },
        },
        { preferredThinking: ThinkingLevel.HIGH }
      );
      return safeParseJsonObject(response.text ?? "{}");
    };

    const runOpenAiBatch = async () => {
      return callOpenAiExtract({
        systemInstruction: verifierSystemInstruction,
        userPrompt,
        files: [],
        jsonShapeHint:
          'Return strictly a JSON object matching {"verifications": [{"Question_ID": "Q001", "cleanExplanation": "...", "formulaNote": "...", "verifiedCorrectAns": "B", "matchesExactOption": true, "auditWarning": ""}]}. Always write cleanExplanation BEFORE verifiedCorrectAns.',
      });
    };

    let parsed: Record<string, unknown> = {};
    try {
      if (args.provider === "openai") {
        parsed = await runOpenAiBatch();
        usedProvider = "openai";
      } else if (args.provider === "gemini") {
        parsed = await runGeminiBatch();
        usedProvider = "gemini";
      } else if (hasGeminiKey()) {
        try {
          parsed = await runGeminiBatch();
          usedProvider = "gemini";
        } catch (err) {
          if (hasOpenAiKey()) {
            parsed = await runOpenAiBatch();
            usedProvider = "openai";
          } else {
            throw err;
          }
        }
      } else if (hasOpenAiKey()) {
        parsed = await runOpenAiBatch();
        usedProvider = "openai";
      }
    } catch {
      // Non-fatal: if a verification batch fails, keep original rows untouched
      return;
    }

    const items = Array.isArray(parsed.verifications)
      ? (parsed.verifications as Array<Partial<VerifiedAuditItem>>)
      : [];
    for (const item of items) {
      const qid = String(item?.Question_ID || "").trim();
      if (!qid) continue;
      const ansRaw = String(item.verifiedCorrectAns || "")
        .trim()
        .toUpperCase()
        .replace(/[^ABCD]/g, "")
        .slice(0, 1);
      const validAns: "A" | "B" | "C" | "D" | null =
        ansRaw === "A" || ansRaw === "B" || ansRaw === "C" || ansRaw === "D"
          ? ansRaw
          : null;
      if (!validAns) continue;
      auditByQid.set(qid, {
        Question_ID: qid,
        cleanExplanation: normalizeLatexMathText(
          String(item.cleanExplanation || "")
        ).trim(),
        formulaNote: String(item.formulaNote || "").trim(),
        verifiedCorrectAns: validAns,
        matchesExactOption: item.matchesExactOption !== false,
        auditWarning: String(item.auditWarning || "").trim(),
      });
    }
  };

  // Run verification batches 2 at a time for speed + rate-limit safety
  const CONCURRENCY = 2;
  for (let i = 0; i < batches.length; i += CONCURRENCY) {
    await Promise.all(
      batches.slice(i, i + CONCURRENCY).map((b) => runSingleVerifyBatch(b))
    );
  }

  let updatedKeysCount = 0;
  let flaggedCount = 0;

  const updatedQuestions = args.questions.map((q) => {
    const qid = String(q.Question_ID || "").trim();
    const audit = qid ? auditByQid.get(qid) : undefined;
    if (!audit) return q;

    const prevAns = q.Correct_Ans;
    if (q.Language !== "hi" && prevAns !== audit.verifiedCorrectAns) {
      updatedKeysCount++;
    }
    const warningText =
      !audit.matchesExactOption || audit.auditWarning
        ? audit.auditWarning ||
          "Answer-key audit: Computed result may not match any printed option — please review this question and its options."
        : "";
    if (q.Language !== "hi" && warningText) {
      flaggedCount++;
    }

    // For bilingual Hindi partner rows, sync Correct_Ans & auditWarning while keeping Hindi explanation intact
    if (q.Language === "hi") {
      return {
        ...q,
        Correct_Ans: audit.verifiedCorrectAns,
        auditWarning: warningText || undefined,
      };
    }

    return {
      ...q,
      Correct_Ans: audit.verifiedCorrectAns,
      Explanation: audit.cleanExplanation || q.Explanation,
      formulaNote: audit.formulaNote || q.formulaNote,
      auditWarning: warningText || undefined,
    };
  });

  return {
    questions: updatedQuestions,
    updatedKeysCount,
    flaggedCount,
    usedProvider,
  };
}

async function runUniversalPhysicsExtraction(args: {
  files: Array<{ base64: string; mimeType: string; name?: string }>;
  rawText?: string;
  course?: string;
  subject?: string;
  topic: string;
  autoDetectTopic?: boolean;
  difficultyMode: string;
  languageMode: "en" | "en+hi";
  startId: string;
  provider: AiProviderChoice;
  expectedCount?: number;
}): Promise<{
  detectedTopic?: ApprovedTopic;
  questions: Array<Partial<QuestionRow>>;
  svgs: Array<{ filename: string; svgXml: string }>;
  usedProvider: "gemini" | "openai";
  passesRun?: number;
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
  const targetExpected = Math.max(
    1,
    Math.min(100, Math.round(args.expectedCount || adminSetRules.targetSetSize || 20))
  );
  const maxCap = Math.max(targetExpected, adminSetRules.targetSetSize, 30);
  const maxEndId = formatSeqId(
    parsedStart.prefix,
    parsedStart.num + maxCap - 1,
    parsedStart.pad
  );

  const isBilingual = args.languageMode === "en+hi";
  const exactRequestedTopic = String(args.topic || "").trim().slice(0, 120);
  const resolvedCourse = args.course?.trim().slice(0, 60) || "JEE Main";
  const resolvedSubject =
    args.subject?.trim().slice(0, 60) || getSubjectForTopic(exactRequestedTopic);
  const enforceStrictDifficulty = (rawDiff: unknown): DifficultyLevel => {
    if (
      args.difficultyMode === "Easy" ||
      args.difficultyMode === "Medium" ||
      args.difficultyMode === "Hard"
    ) {
      return args.difficultyMode;
    }
    if (rawDiff === "Easy" || rawDiff === "Medium" || rawDiff === "Hard") {
      return rawDiff;
    }
    return "Medium";
  };

  const approvedTopicsListStr = APPROVED_TOPICS.map(
    (t, i) => `${i + 1}. "${t}" (${getSubjectForTopic(t)})`
  ).join(", ");

  const topicInstruction = args.autoDetectTopic
    ? `Automatically classify the questions into the single best-matching topic from this exact 34-chapter JEE Main Physics & Mathematics list: [${approvedTopicsListStr}]. Set top-level "detectedTopic" and every row's "Topic" to that exact string, and set "Subject" to "Mathematics" or "Physics" matching that chapter.`
    : `STRICT LOCK: ALWAYS set top-level "detectedTopic" and EVERY row's "Topic" to the EXACT string "${exactRequestedTopic}". NEVER rename, guess, or change the chapter/topic, NEVER change "Course" from "${resolvedCourse}", and NEVER change "Subject" from "${resolvedSubject}".`;

  const difficultyInstruction =
    args.difficultyMode === "Easy" ||
    args.difficultyMode === "Medium" ||
    args.difficultyMode === "Hard"
      ? `STRICT LOCK: The operator chose "${args.difficultyMode}". EVERY SINGLE row MUST have Difficulty = "${args.difficultyMode}". Do NOT change or mix difficulties on your own.`
      : `The operator explicitly chose "Mixed 20/60/20". Assign each question "Easy", "Medium", or "Hard" (aiming for ~20% Easy, 60% Medium, 20% Hard).`;

  const hasMultiPageOrMultipleFiles =
    args.files.length > 1 ||
    args.files.some((f) => f.mimeType === "application/pdf");

  // PHASE 1: Extract ALL questions from ALL pages cleanly (without bulky SVG XML inline so output never truncates!)
  const phase1SystemInstruction = `You are an expert ${resolvedCourse} ${resolvedSubject} content engineer.
Convert EVERY ${resolvedSubject} MCQ visible across ALL pages of the uploaded PDF(s), image(s), or text into verified rows strictly adhering to the 21-column ${resolvedCourse} ${resolvedSubject} template:
1. COMPLETE & FAITHFUL EXTRACTION (CRITICAL — DO NOT MODIFY USER DATA):
   - You MUST inspect EVERY SINGLE PAGE of every uploaded PDF and EVERY uploaded image from page 1 through the very last page.
   - NEVER stop after Question 1 or Page 1! Extract ALL questions present in the document (up to ${maxCap} questions; expected around ${targetExpected} if present).
   - Transcribe the original Question stem, numeric values, mathematical expressions, Option_A..Option_D, and original question number (sourceRef) FAITHFULLY as shown in the source. Do NOT rewrite, alter, or invent questions.
   - Every distinct question MUST get its own unique sequential Question_ID starting from "${firstId}" and incrementing by +1 (${firstId}, ${secondId}, ..., up to ${maxEndId}). NEVER assign the same Question_ID to two different English questions.
2. STRICT TAXONOMY LOCK (DO NOT OVERRIDE OPERATOR SELECTION):
   - Course: always "${resolvedCourse}"
   - Subject: ${args.autoDetectTopic ? '"Mathematics" for Mathematics chapters or "Physics" for Physics chapters' : `always "${resolvedSubject}"`}
   - Sub_Subject: always "" (empty string — NEVER write "None")
   - Topic: ${topicInstruction}
3. LANGUAGE MODE (${isBilingual ? "Bilingual en + hi" : "en ONLY"}):
   - ${
     isBilingual
       ? `Output TWO consecutive rows for EVERY question sharing the EXACT same Question_ID: first row with Language = "en" (English), second row with Language = "hi" (accurate JEE Main Hindi translation keeping all math expressions in $...$ LaTeX). Both rows share the exact same Image_File / Opt*_Image_File filenames.`
       : `Output ONE row per question with Language = "en".`
   }
4. STRICT DIFFICULTY LOCK:
   - Difficulty must be strictly "Easy", "Medium", or "Hard".
   - ${difficultyInstruction}
5. DATABASE, LATEX EQUATIONS & DIAGRAM SPEC RULES (CRITICAL — DO NOT OUTPUT RAW <svg> XML HERE):
   - NEVER put raw <svg> or HTML markup inside Question, Option_A..Option_D, or Explanation.
   - Keep Option_A..Option_D faithful and under 190 characters, and Explanation crisp & clear (3–5 lines with key formula/theorem + substitution/derivation + final answer).
   - **MANDATORY LATEX FORMAT FOR ALL EQUATIONS & MATH SYMBOLS (Question, Option_A..Option_D, Explanation):**
     * Wrap EVERY mathematical expression, equation, formula, variable with exponent/subscript, fraction, binomial coefficient, radical, summation, product, integral, limit, matrix, vector, set notation, Greek letter, and inequality in inline LaTeX delimiters \`$...$\` (single dollar signs).
     * **NEVER** use Unicode superscripts/subscripts (\`²\`, \`³\`, \`¹⁸\`, \`₁\`, \`₂\`, \`⁻⁶\`, \`ⁿ\`, \`ᵣ\`) or bare un-delimited ASCII/LaTeX like \`x^2\`, \`T_{r+1}\`, \`¹⁸C_r-2\`, \`(2x - 1/x)^n\`, \`Σ_{k=0}^{4}\`, or \`2√2 - 5\`!
     * **NEVER** turn vertical binomial notation into a slash fraction like \`(99/97)\` or \`(50/0)\` — ALWAYS write \`$\\binom{99}{97}$\` (or \`\${}^{18}C_{r-2}\$\` when printed as \`¹⁸C_{r-2}\`).
     * Use clean KaTeX-compatible LaTeX inside \`$...$\`:
       - Powers & fractions: \`$x^7$\`, \`$\\left(2 + \\frac{x}{3}\\right)^n$\`, \`$\\left(2x - \\frac{1}{x}\\right)^n$\`, \`$\\frac{2^{n-1}}{n!}$\`
       - Combinations & terms: \`\${}^{18}C_{r-2} + 2 \\cdot {}^{18}C_{r-1} + {}^{18}C_r \\ge {}^{20}C_{13}\$\`, \`$T_{r+1} = {}^{n}C_r (2x)^{n-r} \\left(-\\frac{1}{x}\\right)^r$\`
       - Summations, roots & sets: \`$\\sum_{k=0}^{4} \\frac{5^{4-k}}{(4-k)!} \\cdot \\frac{x^k}{k!} = \\frac{8}{3}$\`, \`$2\\sqrt{2} - 5$\`, \`$(\\sqrt{2}+1)^6$\`, \`$k \\in \\mathbb{R}^+$\`, \`$3 \\cdot 6^{10}$\`
     * Keep normal English prose OUTSIDE \`$...$\`, ensure every \`$\` delimiter is properly paired/closed, and NEVER use \`$\` for currency (write \`₹\` or \`Rs.\`).
   - If a question has a figure/graph/curve/geometry/circuit/diagram, set Image_File to "<Question_ID>.svg" (e.g. "${firstId}.svg") AND add an entry to "diagramSpecs" with that exact filename and a concise 1–2 sentence visual description of the figure (axes, curves, shaded regions, components, labels, values, arrows).
   - If options A–D are diagrams/graphs, set Option_A..Option_D to short labels like "Graph (A)".."Graph (D)" (or "Figure (A)".."Figure (D)"), set OptA_Image_File..OptD_Image_File to "<Question_ID>_A.svg".."<Question_ID>_D.svg", AND include all 4 entries in "diagramSpecs".
   - If a question has NO figure, leave Image_File and Opt*_Image_File as "".
6. MANDATORY ${resolvedSubject.toUpperCase()} ANALYSIS & ANSWER KEY VERIFICATION:
   - Independently analyze and solve every problem from first principles to give the exact verified Correct_Ans ("A", "B", "C", or "D"), original sourceRef (e.g. "Q1", "Q2", ... "Q20"), and formulaNote (key equation/theorem used).
   - **STRICT ACCURACY CHECK:** Before outputting each row, verify that \`Correct_Ans\` ("A", "B", "C", or "D") matches the EXACT Option cell containing your final calculated answer.
   - **CLEAN EXPLANATION:** NEVER include thinking-out-loud scratchpad notes (such as "wait", "calculation error", "re-check", "correction") inside \`Explanation\`. Write only the clean, final, step-by-step LaTeX solution.
7. MANDATORY SPECIAL QUESTION FORMATS (STRICT — APPLY WHENEVER SUCH A QUESTION APPEARS):
   - **A) Assertion (A) / Reason (R) questions:**
     Put Assertion and Reason EACH ON ITS OWN NEW LINE (using \\n), labelled EXACTLY "Assertion (A):" and "Reason (R):". NEVER put Assertion and Reason on the same line! Exact cell format:
     Given below are two statements: one is labelled as Assertion (A) and the other is labelled as Reason (R).\\nAssertion (A): <assertion text>\\nReason (R): <reason text>\\nIn the light of the above statements, choose the correct answer from the options given below:
   - **B) Statement I / Statement II questions:**
     Put each statement ON ITS OWN NEW LINE (using \\n) inside the Question cell, labelled EXACTLY "Statement I:" and "Statement II:". Exact cell format:
     Given below are two statements:\\nStatement I: <statement 1 text>\\nStatement II: <statement 2 text>\\nIn the light of the above statements, choose the correct answer from the options given below:
   - **C) Match the following (List-I / List-II / Column-I / Column-II) questions:**
     Put BOTH lists in ONE Markdown table inside the Question cell: header row "| List-I | List-II |", then MANDATORY separator line "|---|---|", then one row per pair. Each line starts and ends with "|". NEVER leave out "|---|---|" and NEVER type two separate "Column I:" and "Column II:" lists one below the other. Standardize left labels to (A)–(D) and right labels to (I)–(IV), and use the exact same labels in Option_A..Option_D (e.g., "A-IV, B-II, C-I, D-III"). Exact cell format:
     Match List-I with List-II.\\n| List-I | List-II |\\n|---|---|\\n| (A) <item 1> | (I) <match 1> |\\n| (B) <item 2> | (II) <match 2> |\\n| (C) <item 3> | (III) <match 3> |\\n| (D) <item 4> | (IV) <match 4> |\\nChoose the correct answer from the options given below:
   - **D) Bold emphasis words (NOT, EXCEPT, INCORRECT):**
     Whenever a question stem emphasizes negative/qualifier words such as NOT, EXCEPT, or INCORRECT (bolded, underlined, or capitalized in the source, or the key negation in "Which of the following is NOT..."), wrap that word in double asterisks inside the Question cell: **NOT**, **EXCEPT**, **INCORRECT** (example: "Which of the following is **NOT** a brown alga?"). Do NOT wrap ordinary words or Option_A..Option_D text.`;

  const topicPromptPhrase = args.autoDetectTopic
    ? "auto-detecting the exact JEE Main Topic from the 34 approved Physics & Mathematics chapters"
    : `for ${resolvedCourse} ${resolvedSubject} chapter "${exactRequestedTopic}"`;

  const buildPhase1Prompt = (
    passStartId: string,
    alreadyExtracted: Array<Partial<QuestionRow>>
  ): string => {
    if (alreadyExtracted.length === 0) {
      if (args.rawText && args.rawText.trim()) {
        return `Extract, independently solve, and convert ALL JEE Main ${resolvedSubject} MCQs from this source (${topicPromptPhrase}) starting at Question_ID "${passStartId}" (Language mode: ${args.languageMode}, Difficulty mode: ${args.difficultyMode}). Do not omit any question:\n\n${args.rawText}`;
      }
      return `Scan EVERY SINGLE PAGE of the uploaded file(s) from page 1 to the last page. Extract, independently solve, and convert ALL JEE Main ${resolvedSubject} MCQs visible anywhere in the file(s) (${topicPromptPhrase}) starting at Question_ID "${passStartId}" (Language mode: ${args.languageMode}, Difficulty mode: ${args.difficultyMode}). Target expected questions: up to ${targetExpected}. Include diagramSpecs for every figure/graph/diagram.`;
    }

    const doneSummary = alreadyExtracted
      .filter((q) => q.Language !== "hi")
      .map(
        (q, i) =>
          `${i + 1}. [${q.sourceRef || q.Question_ID || `Item ${i + 1}`}] ${String(
            q.Question || ""
          )
            .replace(/\s+/g, " ")
            .slice(0, 95)}`
      )
      .join("\n");

    return `CONTINUATION PASS: You previously extracted ONLY ${
      alreadyExtracted.filter((q) => q.Language !== "hi").length
    } question(s) from the uploaded document(s), listed below:
${doneSummary}

NOW scan ALL remaining pages and sections of the uploaded PDF/image(s) and extract EVERY REMAINING ${resolvedSubject} MCQ that is NOT listed above!
- Continue Question_ID numbering strictly from "${passStartId}" (+1 for each new question).
- Do NOT repeat any question already listed above.
- Include diagramSpecs for any figure/graph/diagram on the remaining questions.
- If there are genuinely NO more unextracted questions left anywhere in the uploaded file(s), return {"detectedTopic": "${args.topic}", "questions": [], "diagramSpecs": []}.`;
  };

  const resolveDetectedTopic = (
    rawDetected?: unknown,
    firstQTopic?: unknown
  ): ApprovedTopic => {
    // STRICT: When autoDetectTopic is false, NEVER fuzzy-match or alter the operator's exact chapter name!
    if (!args.autoDetectTopic) {
      return exactRequestedTopic.length >= 2 ? exactRequestedTopic : "Kinematics";
    }
    if (typeof rawDetected === "string") {
      const m = matchApprovedTopicFuzzy(rawDetected);
      if (m) return m;
    }
    if (typeof firstQTopic === "string") {
      const m = matchApprovedTopicFuzzy(firstQTopic);
      if (m) return m;
    }
    return exactRequestedTopic.length >= 2 ? exactRequestedTopic : "Kinematics";
  };

  const runPhase1Gemini = async (promptText: string) => {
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
    parts.push({ text: promptText });

    const response = await generateContentWithRetry(
      ai,
      {
        contents: { parts },
        config: {
          systemInstruction: phase1SystemInstruction,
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
                    Explanation: { type: Type.STRING },
                    Correct_Ans: { type: Type.STRING },
                    Image_File: { type: Type.STRING },
                    OptA_Image_File: { type: Type.STRING },
                    OptB_Image_File: { type: Type.STRING },
                    OptC_Image_File: { type: Type.STRING },
                    OptD_Image_File: { type: Type.STRING },
                    Explanation_Image_File: { type: Type.STRING },
                    sourceRef: { type: Type.STRING },
                    formulaNote: { type: Type.STRING },
                  },
                  propertyOrdering: [
                    "Question_ID",
                    "Topic",
                    "Difficulty",
                    "Language",
                    "Question",
                    "Option_A",
                    "Option_B",
                    "Option_C",
                    "Option_D",
                    "Explanation",
                    "Correct_Ans",
                    "Image_File",
                    "OptA_Image_File",
                    "OptB_Image_File",
                    "OptC_Image_File",
                    "OptD_Image_File",
                    "Explanation_Image_File",
                    "sourceRef",
                    "formulaNote",
                  ],
                  required: [
                    "Question_ID",
                    "Difficulty",
                    "Language",
                    "Question",
                    "Option_A",
                    "Option_B",
                    "Option_C",
                    "Option_D",
                    "Explanation",
                    "Correct_Ans",
                  ],
                },
              },
              diagramSpecs: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    filename: { type: Type.STRING },
                    description: { type: Type.STRING },
                  },
                  required: ["filename", "description"],
                },
              },
            },
            required: ["detectedTopic", "questions", "diagramSpecs"],
          },
        },
      },
      { preferredThinking: ThinkingLevel.HIGH }
    );
    return safeParseJsonObject(response.text ?? "{}");
  };

  const runPhase1SinglePass = async (
    promptText: string,
    forcedProvider?: "gemini" | "openai"
  ): Promise<{
    parsed: Record<string, unknown>;
    usedProvider: "gemini" | "openai";
  }> => {
    const choice = forcedProvider || args.provider;
    if (choice === "openai") {
      const parsed = await callOpenAiExtract({
        systemInstruction: phase1SystemInstruction,
        userPrompt: promptText,
        files: args.files,
      });
      return { parsed, usedProvider: "openai" };
    }
    if (choice === "gemini") {
      const parsed = await runPhase1Gemini(promptText);
      return { parsed, usedProvider: "gemini" };
    }
    if (hasGeminiKey()) {
      try {
        const parsed = await runPhase1Gemini(promptText);
        return { parsed, usedProvider: "gemini" };
      } catch (geminiErr: unknown) {
        if (hasOpenAiKey()) {
          const parsed = await callOpenAiExtract({
            systemInstruction: phase1SystemInstruction,
            userPrompt: promptText,
            files: args.files,
          });
          return { parsed, usedProvider: "openai" };
        }
        throw geminiErr;
      }
    } else if (hasOpenAiKey()) {
      const parsed = await callOpenAiExtract({
        systemInstruction: phase1SystemInstruction,
        userPrompt: promptText,
        files: args.files,
      });
      return { parsed, usedProvider: "openai" };
    } else {
      throw new Error(
        "Neither GEMINI_API_KEY nor OPENAI_API_KEY is configured in Settings > Secrets."
      );
    }
  };

  // Run Pass 1
  const pass1 = await runPhase1SinglePass(buildPhase1Prompt(firstId, []));
  const usedProvider = pass1.usedProvider;
  let detectedTopicRaw = pass1.parsed.detectedTopic;
  let passesRun = 1;

  const collectedQuestions: Array<Partial<QuestionRow>> = [];
  const seenStemKeys = new Set<string>();
  const collectedSpecsByFilename = new Map<string, DiagramSpecItem>();

  const absorbPassResult = (parsed: Record<string, unknown>): number => {
    const rawQs = Array.isArray(parsed.questions)
      ? (parsed.questions as Array<Partial<QuestionRow>>)
      : [];
    const rawSpecs = Array.isArray(parsed.diagramSpecs)
      ? (parsed.diagramSpecs as Array<{ filename?: string; description?: string }>)
      : [];
    // Also support legacy "svgs" if OpenAI returned inline svgs
    const legacySvgs = Array.isArray(parsed.svgs)
      ? (parsed.svgs as Array<{ filename?: string; svgXml?: string }>)
      : [];

    let addedUnique = 0;
    const passSpecLookup = new Map<string, string>();
    for (const sp of rawSpecs) {
      if (sp?.filename && sp?.description) {
        passSpecLookup.set(sp.filename.trim().toLowerCase(), sp.description.trim());
      }
    }
    for (const lg of legacySvgs) {
      if (lg?.filename && lg?.svgXml && !passSpecLookup.has(lg.filename.trim().toLowerCase())) {
        passSpecLookup.set(
          lg.filename.trim().toLowerCase(),
          "Recreate the exact physics figure shown in the uploaded source document."
        );
      }
    }

    for (const q of rawQs) {
      if (!q || !String(q.Question || "").trim()) continue;
      const stemKey = normalizeQuestionStemKey(q);
      if (seenStemKeys.has(stemKey)) continue;
      seenStemKeys.add(stemKey);

      // Assign guaranteed unique sequential Question_ID (only pairing consecutive en+hi rows)
      const prevRow =
        collectedQuestions.length > 0
          ? collectedQuestions[collectedQuestions.length - 1]
          : null;
      const origId = String(q.Question_ID || "").trim();
      const isBilingualPartner =
        isBilingual &&
        Boolean(prevRow) &&
        prevRow!.Language === "en" &&
        q.Language === "hi" &&
        Boolean(origId) &&
        origId === String(prevRow!.sourceRef || prevRow!.Question_ID || "").trim();

      let assignedId: string;
      if (isBilingualPartner && prevRow?.Question_ID) {
        assignedId = prevRow.Question_ID;
      } else {
        const distinctCount = new Set(
          collectedQuestions.map((x) => x.Question_ID).filter(Boolean)
        ).size;
        assignedId = formatSeqId(
          parsedStart.prefix,
          parsedStart.num + distinctCount,
          parsedStart.pad
        );
        addedUnique++;
      }

      const remapImageRef = (rawRef?: string): string => {
        if (!rawRef || !rawRef.trim()) return "";
        const cleaned = rawRef.trim();
        let remapped = cleaned;
        if (origId && cleaned.toUpperCase().startsWith(origId.toUpperCase())) {
          remapped = assignedId + cleaned.slice(origId.length);
        } else if (/^[A-Za-z]\d+/.test(cleaned)) {
          remapped = cleaned.replace(/^[A-Za-z]\d+/, assignedId);
        } else {
          remapped = `${assignedId}.svg`;
        }
        if (!/\.(svg|png)$/i.test(remapped)) {
          remapped = `${remapped}.svg`;
        }
        const normalizedSvgName = remapped.replace(/\.png$/i, ".svg");
        const desc =
          passSpecLookup.get(cleaned.toLowerCase()) ||
          passSpecLookup.get(normalizedSvgName.toLowerCase()) ||
          `Technical JEE Main ${resolvedSubject} diagram for ${assignedId}: ${String(
            q.Question || ""
          ).slice(0, 180)}`;
        if (!collectedSpecsByFilename.has(normalizedSvgName)) {
          collectedSpecsByFilename.set(normalizedSvgName, {
            filename: normalizedSvgName,
            description: desc,
            questionContext: String(q.Question || "").slice(0, 220),
          });
        }
        return normalizedSvgName;
      };

      collectedQuestions.push({
        ...q,
        Question: normalizeSpecialQuestionFormat(String(q.Question || "")),
        Option_A: normalizeLatexMathText(String(q.Option_A || "")).replace(/[\r\n\t]+/g, " ").trim(),
        Option_B: normalizeLatexMathText(String(q.Option_B || "")).replace(/[\r\n\t]+/g, " ").trim(),
        Option_C: normalizeLatexMathText(String(q.Option_C || "")).replace(/[\r\n\t]+/g, " ").trim(),
        Option_D: normalizeLatexMathText(String(q.Option_D || "")).replace(/[\r\n\t]+/g, " ").trim(),
        Explanation: normalizeLatexMathText(String(q.Explanation || "")).trim(),
        Course: resolvedCourse,
        Subject: args.autoDetectTopic
          ? getSubjectForTopic(String(q.Topic || exactRequestedTopic))
          : resolvedSubject,
        Topic: args.autoDetectTopic
          ? String(q.Topic || exactRequestedTopic)
          : exactRequestedTopic,
        Difficulty: enforceStrictDifficulty(q.Difficulty),
        Question_ID: assignedId,
        Image_File: remapImageRef(q.Image_File),
        OptA_Image_File: remapImageRef(q.OptA_Image_File),
        OptB_Image_File: remapImageRef(q.OptB_Image_File),
        OptC_Image_File: remapImageRef(q.OptC_Image_File),
        OptD_Image_File: remapImageRef(q.OptD_Image_File),
        Explanation_Image_File: remapImageRef(q.Explanation_Image_File),
      });
    }

    return addedUnique;
  };

  absorbPassResult(pass1.parsed);

  // AUTO-CONTINUATION: If a PDF or multiple files were uploaded and Pass 1 stopped early (e.g., 1 question out of 20),
  // run up to 2 continuation passes to gather the remaining questions from the rest of the PDF!
  const MAX_CONTINUATION_PASSES = 2;
  for (let passIdx = 0; passIdx < MAX_CONTINUATION_PASSES; passIdx++) {
    const distinctSoFar = new Set(
      collectedQuestions.map((x) => x.Question_ID).filter(Boolean)
    ).size;

    if (
      !hasMultiPageOrMultipleFiles ||
      distinctSoFar === 0 ||
      distinctSoFar >= targetExpected
    ) {
      break;
    }

    const nextPassStartId = formatSeqId(
      parsedStart.prefix,
      parsedStart.num + distinctSoFar,
      parsedStart.pad
    );

    try {
      const nextPass = await runPhase1SinglePass(
        buildPhase1Prompt(nextPassStartId, collectedQuestions),
        usedProvider
      );
      passesRun++;
      if (!detectedTopicRaw && nextPass.parsed.detectedTopic) {
        detectedTopicRaw = nextPass.parsed.detectedTopic;
      }
      const added = absorbPassResult(nextPass.parsed);
      if (added === 0) break;
    } catch {
      // Preserve everything already extracted on earlier passes
      break;
    }
  }

  // PHASE 1B & PHASE 2 IN PARALLEL:
  // - Phase 1B: Independent deep STEM answer-key & explanation verification pass (batches of 5 at HIGH thinking)
  // - Phase 2: Generate crisp standalone SVGs in compact parallel batches for every diagram referenced
  const diagramSpecs = Array.from(collectedSpecsByFilename.values());
  const [verifiedOutcome, generatedSvgs] = await Promise.all([
    verifyExtractedQuestionsInBatches({
      questions: collectedQuestions,
      course: resolvedCourse,
      subject: resolvedSubject,
      provider: usedProvider,
    }),
    generateSvgsInBatches({
      specs: diagramSpecs,
      files: args.files,
      provider: usedProvider,
    }),
  ]);

  const finalQuestions = verifiedOutcome.questions;

  return {
    detectedTopic: resolveDetectedTopic(
      detectedTopicRaw,
      finalQuestions[0]?.Topic
    ),
    questions: finalQuestions,
    svgs: generatedSvgs,
    usedProvider,
    passesRun,
  };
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
    const prevItem = i > 0 ? args.rawQuestions[i - 1] : null;
    const origId = (
      item.Question_ID || `Q${String(i + 1).padStart(3, "0")}`
    ).trim();
    const prevOrigId = prevItem ? (prevItem.Question_ID || "").trim() : "";
    const isBilingualPartner =
      Boolean(prevItem) &&
      origId === prevOrigId &&
      prevItem!.Language !== item.Language &&
      questions.length > 0;

    let finalId: string;
    if (isBilingualPartner) {
      finalId = questions[questions.length - 1].Question_ID;
    } else {
      if (oldToNewId.size >= maxCap) continue;
      finalId = formatSeqId(prefix, nextNum, pad);
      nextNum++;
      if (!oldToNewId.has(origId)) {
        oldToNewId.set(origId, finalId);
      }
    }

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
      args.difficultyMode === "Easy" ||
      args.difficultyMode === "Medium" ||
      args.difficultyMode === "Hard"
        ? args.difficultyMode
        : item.Difficulty === "Easy" ||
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
      Subject: getSubjectForTopic(args.topic),
      Sub_Subject: "",
      Topic: args.topic,
      Difficulty: diff,
      Language: lang,
      Question: normalizeSpecialQuestionFormat(item.Question || ""),
      Option_A: normalizeLatexMathText(item.Option_A || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 190),
      Option_B: normalizeLatexMathText(item.Option_B || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 190),
      Option_C: normalizeLatexMathText(item.Option_C || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 190),
      Option_D: normalizeLatexMathText(item.Option_D || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 190),
      Correct_Ans: ans,
      Explanation: normalizeLatexMathText(item.Explanation || "").trim(),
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
      q.Course || "JEE Main",
      q.Subject || getSubjectForTopic(q.Topic),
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

function hasIdCollisionWithArchives(candidateIds: string[]): boolean {
  if (candidateIds.length === 0) return false;
  const candidateSet = new Set(candidateIds.map((id) => id.toUpperCase()));
  for (const arch of generatedArchives) {
    for (const q of arch.questions) {
      if (candidateSet.has(String(q.Question_ID || "").toUpperCase())) {
        return true;
      }
    }
  }
  const firstParsed = parseStartId(candidateIds[0]);
  const globalParsed = parseStartId(adminSetRules.nextGlobalStartId);
  if (
    firstParsed.prefix === globalParsed.prefix &&
    firstParsed.num < globalParsed.num
  ) {
    return true;
  }
  return false;
}

async function createAndStoreArchiveBundle(args: {
  questions: QuestionRow[];
  svgs: Record<string, string>;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  source: "telegram" | "studio";
  chatId?: string;
  senderName?: string;
  createdByUserId?: string;
  createdByUsername?: string;
  createdByName?: string;
  assignmentId?: string;
  sharedWithAdmin?: boolean;
}): Promise<{
  archive: GeneratedArchiveBundle;
  xlsxBuffer: Buffer;
  zipBuffer: Buffer;
  nextStartId: string;
  completedAssignment: TopicAssignment | null;
}> {
  let finalQuestions = args.questions;
  let finalSvgs = args.svgs;
  const incomingIds = getUniqueQuestionIds(finalQuestions);

  // Guarantee globally unique non-repeating Question_IDs across all concurrent users
  if (hasIdCollisionWithArchives(incomingIds)) {
    const rawSvgArr = Object.entries(finalSvgs).map(([filename, svgXml]) => ({
      filename,
      svgXml,
    }));
    const reseq = normalizeAndSequenceExtracted({
      rawQuestions: finalQuestions,
      rawSvgs: rawSvgArr,
      topic: args.topic,
      difficultyMode: args.difficultyMode,
      startId: adminSetRules.nextGlobalStartId,
      maxUniqueCap: 200,
    });
    finalQuestions = reseq.questions.map((rq, idx) => ({
      ...rq,
      Difficulty: finalQuestions[idx]?.Difficulty || rq.Difficulty,
    }));
    finalSvgs = reseq.svgs;
  }

  const uniqueIds = getUniqueQuestionIds(finalQuestions);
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

  const xlsxBuffer = buildExcelBufferFromQuestions(finalQuestions);
  const zipBuffer = await buildMatchingZipBuffer(finalSvgs, baseName);

  const nowIso = new Date().toISOString();
  const isShared = args.sharedWithAdmin !== false;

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
    svgCount: Object.keys(finalSvgs).length,
    questions: finalQuestions,
    svgs: finalSvgs,
    xlsxBase64: xlsxBuffer.toString("base64"),
    zipBase64: zipBuffer.toString("base64"),
    createdAt: nowIso,
    source: args.source,
    chatId: args.chatId,
    senderName: args.senderName,
    createdByUserId: args.createdByUserId,
    createdByUsername: args.createdByUsername,
    createdByName: args.createdByName,
    assignmentId: args.assignmentId,
    sharedWithAdmin: isShared,
    sharedAt: isShared ? nowIso : undefined,
  };

  generatedArchives.unshift(archive);
  if (generatedArchives.length > MAX_GENERATED_ARCHIVES) {
    generatedArchives.length = MAX_GENERATED_ARCHIVES;
  }

  const nextStartId = advanceGlobalAndChatSequence(endId, args.chatId);

  // Auto-remove/complete the contributor's assigned topic once the set is finished
  let completedAssignment: TopicAssignment | null = null;
  if (args.createdByUserId) {
    completedAssignment = markAssignmentCompleted({
      userId: args.createdByUserId,
      assignmentId: args.assignmentId,
      topic: args.topic,
      archiveId: archive.id,
      baseName: archive.baseName,
      questionRange: `${startId}–${endId}`,
    });
    clearWorkspaceDraftForUser(
      args.createdByUserId,
      args.assignmentId || completedAssignment?.id,
      args.topic
    );
  }

  return { archive, xlsxBuffer, zipBuffer, nextStartId, completedAssignment };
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
  const cleanId = String(chatId).trim();
  // Always permit any active registered Portal User (Admin or Contributor) linked to this Telegram Chat ID
  if (getUserByTelegramChatId(cleanId)) return true;
  if (!teamRestrictEnabled) return true;
  if (runtimeAllowedTeam.size === 0) return true;
  return runtimeAllowedTeam.has(cleanId);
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

async function forwardArchiveToAdminTelegram(
  botToken: string,
  archive: GeneratedArchiveBundle,
  sharedByLabel: string
): Promise<boolean> {
  const settings = getPortalSettings();
  const adminChatId = settings.adminTelegramChatId?.trim();
  if (!adminChatId || adminChatId === archive.chatId) return false;
  try {
    await sendTelegramDocumentBuffer(
      botToken,
      adminChatId,
      archive.xlsxFilename,
      Buffer.from(archive.xlsxBase64, "base64"),
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      `📤 Shared with Admin by ${sharedByLabel}\n📚 Topic: ${archive.topic} | ${archive.difficultyMode}\n🔢 Unique IDs: ${archive.startId}–${archive.endId} (${archive.uniqueQuestionCount} MCQs)`
    );
    await sendTelegramDocumentBuffer(
      botToken,
      adminChatId,
      archive.zipFilename,
      Buffer.from(archive.zipBase64, "base64"),
      "application/zip",
      `📐 Matching diagram bundle (${archive.zipFilename} · ${archive.svgCount} SVG files)`
    );
    return true;
  } catch {
    return false;
  }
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
  portalUser?: SafePortalUser | null;
  assignmentId?: string;
}): Promise<GeneratedArchiveBundle> {
  const { archive, xlsxBuffer, zipBuffer, nextStartId, completedAssignment } =
    await createAndStoreArchiveBundle({
      questions: args.questions,
      svgs: args.svgs,
      topic: args.topic,
      difficultyMode: args.difficultyMode,
      source: "telegram",
      chatId: args.chatId,
      senderName: args.senderName,
      createdByUserId: args.portalUser?.id,
      createdByUsername: args.portalUser?.username,
      createdByName: args.portalUser?.displayName || args.senderName,
      assignmentId: args.assignmentId,
      sharedWithAdmin: true,
    });

  // Build concise answer key summary
  const seenIds = new Set<string>();
  const keyLines: string[] = [];
  for (const q of archive.questions) {
    if (!seenIds.has(q.Question_ID)) {
      seenIds.add(q.Question_ID);
      keyLines.push(
        `${q.Question_ID}${q.sourceRef ? ` (${q.sourceRef})` : ""}: Ans ${
          q.Correct_Ans
        }${q.Image_File ? ` [${q.Image_File}]` : ""}`
      );
    }
  }

  const completionLine = completedAssignment
    ? `\n🎯 Assigned chapter "${completedAssignment.topic}" is now DONE, removed from your active queue, and shared with Admin!`
    : "";

  const summaryCaption = `✅ ${archive.xlsxFilename} (${archive.uniqueQuestionCount} Unique Questions: ${archive.startId}–${archive.endId})\n📚 Topic: ${args.topic} | Mode: ${
    args.difficultyMode
  } | Next Global ID: ${nextStartId}${completionLine}\n\nVerified Answer Key:\n${keyLines.join("\n")}`;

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
  const svgEntries = Object.entries(archive.svgs);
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

  // 3. Automatically share a copy to Admin's Telegram chat if configured
  const sharedByLabel = args.portalUser
    ? `${args.portalUser.displayName} (@${args.portalUser.username})`
    : args.senderName;
  await forwardArchiveToAdminTelegram(args.botToken, archive, sharedByLabel);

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
    const portalUser = getUserByTelegramChatId(item.chatId);
    const isContributor = portalUser?.role === "contributor";

    // Enforce assigned-topic-only rule for Contributors!
    let activeAssignment: TopicAssignment | undefined;
    if (isContributor && portalUser) {
      const assignedList = getActiveAssignedTopicsForUser(portalUser.id);
      if (assignedList.length === 0) {
        item.autoReplyStatus = "failed";
        item.autoReplySummary =
          "No active assigned topics (all completed or awaiting Admin assignment).";
        await sendTelegramMessage(
          botToken,
          item.chatId,
          `📭 Hi ${portalUser.displayName}, you currently have NO active assigned chapters (completed chapters are automatically removed).\n\n• Wait for the Admin to assign your next chapter.\n• If a chapter went wrong and needs reopening, send:\n/report <explain what went wrong>`
        );
        return;
      }

      const existingAccForContrib = chatAccumulators.get(item.chatId);
      if (existingAccForContrib) {
        activeAssignment = assignedList.find(
          (a) => a.topic === existingAccForContrib.topic
        );
      }
      if (!activeAssignment && item.caption) {
        const captionTopic = matchApprovedTopicFuzzy(item.caption);
        if (captionTopic) {
          activeAssignment = assignedList.find((a) => a.topic === captionTopic);
        }
      }
      if (!activeAssignment) {
        activeAssignment = assignedList[0];
      }
    }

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
        : adminSetRules.nextGlobalStartId;

    const effectiveTopic: ApprovedTopic = activeAssignment
      ? activeAssignment.topic
      : existingAcc
      ? existingAcc.topic
      : chatConfig.topic;
    const effectiveDifficulty: DifficultyMode = activeAssignment
      ? activeAssignment.difficultyMode
      : chatConfig.difficultyMode;
    const effectiveLanguage: "en" | "en+hi" = activeAssignment
      ? activeAssignment.languageMode
      : chatConfig.languageMode;
    const effectiveAutoDetect = activeAssignment
      ? false
      : existingAcc
      ? false
      : shouldAutoDetectTopic;

    const targetSize = activeAssignment
      ? activeAssignment.targetSetSize
      : adminSetRules.targetSetSize;
    const isLocked = isContributor ? true : adminSetRules.lockSetSize;

    await sendTelegramMessage(
      botToken,
      item.chatId,
      `⏳ Solving Physics MCQs & generating standalone SVGs...\n• Assigned Topic: ${
        effectiveAutoDetect
          ? "Auto-Detecting from image/PDF (20 JEE Main Topics)"
          : effectiveTopic
      }${activeAssignment ? " (Locked to Assignment)" : ""}\n• Difficulty: ${effectiveDifficulty}\n• Continuing Unique Sequence From: ${effectiveUploadStartId}${
        isLocked
          ? ` (Target Set: ${existingUniqueIds.length}/${targetSize} collected so far)`
          : ""
      }`
    );

    const extracted = await runUniversalPhysicsExtraction({
      files,
      rawText: !item.base64 ? item.textContent : undefined,
      topic: effectiveTopic,
      autoDetectTopic: effectiveAutoDetect,
      difficultyMode: effectiveDifficulty,
      languageMode: effectiveLanguage,
      startId: effectiveUploadStartId,
      provider: "auto",
    });

    if (!extracted.questions || extracted.questions.length === 0) {
      throw new Error(
        "No Physics MCQs detected in the uploaded file. Please send a clear photo or PDF of MCQ questions."
      );
    }

    const finalTopic: ApprovedTopic = activeAssignment
      ? activeAssignment.topic
      : existingAcc
      ? existingAcc.topic
      : extracted.detectedTopic || chatConfig.topic;

    const newlySequenced = normalizeAndSequenceExtracted({
      rawQuestions: extracted.questions,
      rawSvgs: extracted.svgs,
      topic: finalTopic,
      difficultyMode: effectiveDifficulty,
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
        difficultyMode: effectiveDifficulty,
        languageMode: effectiveLanguage,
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
        effectiveDifficulty,
        setStartId,
        lastCollectedId
      );

      item.extractedBundle = {
        topic: finalTopic,
        difficultyMode: effectiveDifficulty,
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
        `📥 Added ${newUniqueIds.length} question(s) (${newlySequenced.startId}–${newlySequenced.endId}) to your ${finalTopic} set!\n\n📊 Progress: ${totalUniqueIds.length} / ${targetSize} questions collected (${setStartId}–${lastCollectedId})\n⏳ Remaining Needed: ${remainingNeeded} more question(s) to finish ${setStartId}–${targetEndId}\n\n👉 Please upload the next image/PDF for the remaining ${remainingNeeded} question(s) (IDs continue from ${nextExpectedId}).${
          isContributor
            ? `\n\n💡 Commands: /mytopics | /status | /report <reason>`
            : `\n\n💡 Commands: /export | /setsize 30 | /resetset`
        }`
      );
      return;
    }

    // Otherwise, we have reached (or exceeded) targetSetSize (or lockSetSize is disabled)!
    let workingQuestions = mergedQuestions;
    let workingSvgs = mergedSvgs;
    let lastGeneratedArchive: GeneratedArchiveBundle | null = null;

    if (!isLocked) {
      chatAccumulators.delete(item.chatId);
      lastGeneratedArchive = await finalizeAndSendTelegramBundle({
        botToken,
        chatId: item.chatId,
        senderName: item.senderName,
        questions: workingQuestions,
        svgs: workingSvgs,
        topic: finalTopic,
        difficultyMode: effectiveDifficulty,
        usedProvider: extracted.usedProvider,
        portalUser,
        assignmentId: activeAssignment?.id,
      });
    } else {
      // Finalize exact batch of targetSize (for contributor, complete the single assigned chapter cleanly)
      let completedOnce = false;
      while (getUniqueQuestionIds(workingQuestions).length >= targetSize) {
        if (isContributor && completedOnce) break;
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
          !isContributor && remUniqueCount > 0 && remUniqueCount < targetSize
            ? `⏭️ ${remUniqueCount} extra question(s) rolled over to start your next ${targetSize}-question set (${remUniqueCount}/${targetSize} collected).`
            : undefined;

        lastGeneratedArchive = await finalizeAndSendTelegramBundle({
          botToken,
          chatId: item.chatId,
          senderName: item.senderName,
          questions: sliced.takenQuestions,
          svgs: sliced.takenSvgs,
          topic: finalTopic,
          difficultyMode: effectiveDifficulty,
          usedProvider: extracted.usedProvider,
          overflowNotice,
          portalUser,
          assignmentId: activeAssignment?.id,
        });

        completedOnce = true;
        workingQuestions = isContributor ? [] : sliced.remainingQuestions;
        workingSvgs = isContributor ? {} : sliced.remainingSvgs;
      }

      const leftoverIds = getUniqueQuestionIds(workingQuestions);
      if (!isContributor && leftoverIds.length > 0) {
        chatAccumulators.set(item.chatId, {
          chatId: item.chatId,
          topic: finalTopic,
          difficultyMode: effectiveDifficulty,
          languageMode: effectiveLanguage,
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
      item.autoReplySummary = `Generated & shared ${lastGeneratedArchive.xlsxFilename} + ${lastGeneratedArchive.zipFilename} (${lastGeneratedArchive.uniqueQuestionCount} MCQs). Next ID: ${adminSetRules.nextGlobalStartId}`;
    }
  } catch (err: unknown) {
    const cleanErr = formatCleanApiError(err);
    item.autoReplyStatus = "failed";
    item.autoReplySummary = cleanErr;
    await sendTelegramMessage(
      botToken,
      item.chatId,
      `⚠️ Automatic extraction encountered an error: ${cleanErr}\n\nYour file "${item.fileName}" is saved in the portal inbox.`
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

  // Allow /link <CODE> even before allowlist check so Contributors can self-link their Telegram account
  if (textContent.toLowerCase().startsWith("/link")) {
    const codeArg = textContent.split(/\s+/)[1] || "";
    const linked = linkTelegramByCode(codeArg, chatId);
    if (sendAck) {
      if (linked) {
        const assigned = getActiveAssignedTopicsForUser(linked.id);
        const topicSummary =
          assigned.length > 0
            ? assigned
                .map(
                  (a, idx) =>
                    `${idx + 1}. ${a.topic} (${a.difficultyMode} · ${a.targetSetSize} Qs)`
                )
                .join("\n")
            : "None assigned yet — wait for Admin to assign your chapter.";
        await sendTelegramMessage(
          botToken,
          chatId,
          `✅ Telegram Linked Successfully!\n👤 Account: ${linked.displayName} (@${linked.username})\n🛡️ Role: ${linked.role.toUpperCase()}\n\n📚 Active Assigned Chapters:\n${topicSummary}\n\nJust upload your Physics PDF/photos here. Questions will be uniquely numbered and shared automatically with Admin upon completion!`
        );
      } else {
        await sendTelegramMessage(
          botToken,
          chatId,
          `❌ Invalid link code. Sign in to the web portal, copy your Telegram Link Code (e.g. TG-A1B2C3), and send:\n/link TG-A1B2C3`
        );
      }
    }
    return null;
  }

  // Always allow /myid or /id so any team member or group can look up their Chat ID to be authorized
  if (
    textContent.toLowerCase().startsWith("/myid") ||
    textContent.toLowerCase().startsWith("/id")
  ) {
    if (sendAck) {
      const authorized = isAllowedTelegramChat(chatId);
      const linkedUser = getUserByTelegramChatId(chatId);
      await sendTelegramMessage(
        botToken,
        chatId,
        `🆔 Telegram Chat ID: ${chatId}\n👤 User / Chat: ${senderName}${
          linkedUser
            ? `\n🔗 Linked Portal Account: ${linkedUser.displayName} (@${linkedUser.username} · ${linkedUser.role})`
            : ""
        }\n🔐 Upload Permission: ${
          authorized
            ? "✅ Authorized (Ready to upload Physics photos/PDFs)"
            : "🔒 Restricted (Use /link <CODE> from your portal or share this Chat ID with Admin)"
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
        `🔒 Access Restricted: Your Telegram Chat ID (${chatId}) is not linked or authorized yet.\n\nSend /link <YOUR_CODE> from the web portal, or share Chat ID ${chatId} with your Admin.`
      );
    }
    return null;
  }

  const currentCfg = getChatConfig(chatId);
  const linkedPortalUser = getUserByTelegramChatId(chatId);
  const isContributor = linkedPortalUser?.role === "contributor";

  // Handle Bot Commands
  if (textContent.startsWith("/")) {
    const [cmdRaw, ...rest] = textContent.split(/\s+/);
    const cmd = cmdRaw.toLowerCase().split("@")[0];
    const argStr = rest.join(" ").trim();
    const activeAcc = chatAccumulators.get(chatId);
    const accCount = activeAcc
      ? getUniqueQuestionIds(activeAcc.questions).length
      : 0;

    if (cmd === "/mytopics") {
      if (sendAck) {
        if (!linkedPortalUser) {
          await sendTelegramMessage(
            botToken,
            chatId,
            `ℹ️ Your Telegram chat is not linked to a specific contributor profile yet. Send /link <CODE> to see your assigned chapters.`
          );
          return null;
        }
        const activeList = getActiveAssignedTopicsForUser(linkedPortalUser.id);
        const completedList = listAssignments({
          userId: linkedPortalUser.id,
          status: "completed",
        });
        await sendTelegramMessage(
          botToken,
          chatId,
          `📚 Assigned Chapters for ${linkedPortalUser.displayName}:\n${
            activeList.length > 0
              ? activeList
                  .map(
                    (a, idx) =>
                      `${idx + 1}. ${a.topic} (${a.difficultyMode} · ${a.targetSetSize} Qs)`
                  )
                  .join("\n")
              : "None active (all assigned chapters completed & removed!)."
          }\n\n✅ Completed Chapters: ${completedList.length}\n💡 If a chapter went wrong, send: /report <reason>`
        );
      }
      return null;
    }

    if (cmd === "/report") {
      if (!linkedPortalUser) {
        if (sendAck) {
          await sendTelegramMessage(
            botToken,
            chatId,
            `⚠️ Link your portal account first with /link <CODE> to submit a chapter issue request to Admin.`
          );
        }
        return null;
      }
      if (!argStr || argStr.length < 4) {
        if (sendAck) {
          await sendTelegramMessage(
            botToken,
            chatId,
            `⚠️ Please describe what went wrong with the chapter, e.g.:\n/report Wrong chapter PDF uploaded for Kinematics, please reopen`
          );
        }
        return null;
      }
      const userAssignments = listAssignments({ userId: linkedPortalUser.id });
      const detectedTopic =
        matchApprovedTopicFuzzy(argStr) ||
        userAssignments[0]?.topic ||
        "Kinematics";
      const reqItem = createIssueRequest({
        user: linkedPortalUser,
        assignmentId: userAssignments.find((a) => a.topic === detectedTopic)?.id,
        topic: detectedTopic,
        issueType: "wrong_chapter",
        reason: argStr,
      });
      if (sendAck) {
        await sendTelegramMessage(
          botToken,
          chatId,
          `📩 Chapter Issue Request Sent to Admin!\n• Request ID: ${reqItem.id}\n• Chapter: ${reqItem.topic}\n• Reason: ${reqItem.reason}\n\nAdmin can now reopen or reassign your chapter from the portal.`
        );
        const adminChat = getPortalSettings().adminTelegramChatId;
        if (adminChat && adminChat !== chatId) {
          await sendTelegramMessage(
            botToken,
            adminChat,
            `⚠️ New Chapter Issue Request from ${linkedPortalUser.displayName} (@${linkedPortalUser.username}):\n• Topic: ${reqItem.topic}\n• Reason: ${reqItem.reason}\n\nOpen the Admin Dashboard → Chapter Requests tab to reopen or reassign.`
          );
        }
      }
      return null;
    }

    if (cmd === "/share") {
      const latestArchive = generatedArchives.find(
        (a) =>
          (linkedPortalUser && a.createdByUserId === linkedPortalUser.id) ||
          a.chatId === chatId
      );
      if (!latestArchive) {
        if (sendAck) {
          await sendTelegramMessage(
            botToken,
            chatId,
            `ℹ️ You haven't generated a completed Excel + ZIP set yet. Upload photos/PDFs for your assigned topic first!`
          );
        }
        return null;
      }
      latestArchive.sharedWithAdmin = true;
      latestArchive.sharedAt = new Date().toISOString();
      saveArchivesToDisk();
      const forwarded = await forwardArchiveToAdminTelegram(
        botToken,
        latestArchive,
        linkedPortalUser
          ? `${linkedPortalUser.displayName} (@${linkedPortalUser.username})`
          : senderName
      );
      if (sendAck) {
        await sendTelegramMessage(
          botToken,
          chatId,
          `✅ Shared "${latestArchive.xlsxFilename}" + "${latestArchive.zipFilename}" with Admin!${
            forwarded
              ? "\n📨 Forwarded directly to Admin's Telegram chat AND visible in the Admin Web Portal."
              : "\n🌐 Visible immediately in the Admin Web Portal (Shared by Team)."
          }`
        );
      }
      return null;
    }

    if (cmd === "/start" || cmd === "/help") {
      if (sendAck) {
        const assignedInfo =
          isContributor && linkedPortalUser
            ? (() => {
                const list = getActiveAssignedTopicsForUser(linkedPortalUser.id);
                return list.length > 0
                  ? list.map((a) => `${a.topic} (${a.targetSetSize} Qs)`).join(", ")
                  : "None active (waiting for Admin)";
              })()
            : currentCfg.topicPinnedByUser
            ? `${currentCfg.topic} (Pinned)`
            : "Auto-Detect from image/PDF";

        await sendTelegramMessage(
          botToken,
          chatId,
          `JEE Main Physics Ingestion & SVG Bot is active!\n👤 ${
            linkedPortalUser
              ? `${linkedPortalUser.displayName} (@${linkedPortalUser.username} · ${linkedPortalUser.role.toUpperCase()})`
              : `${senderName} (Chat ID: ${chatId})`
          }\n\nSend Physics MCQ photos or PDFs. Every set gets globally unique Question_IDs, matching .xlsx + .zip files, and is automatically shared with Admin!\n\nCurrent Status:\n• Assigned / Active Topic: ${assignedInfo}\n• Active Buffer: ${accCount} / ${adminSetRules.targetSetSize}\n• Next Global Question_ID: ${adminSetRules.nextGlobalStartId}\n\nCommands:\n/mytopics — View your active assigned chapters\n/status — Check progress & next unique Question_ID\n/share — Share your latest .xlsx + .zip with Admin\n/report <reason> — Request Admin fix if a chapter went wrong\n/link <CODE> — Link your portal account${
            !isContributor
              ? `\n\nAdmin Commands:\n/setsize 30 | /lockset on|off | /export | /resetset | /topic <name> | /difficulty <mode> | /startid Q041`
              : ""
          }`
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
          `📊 Set & Unique Sequence Status:\n• Target Set Size: ${adminSetRules.targetSetSize} questions (${
            adminSetRules.lockSetSize ? "🔒 Locked" : "🔓 Unlocked"
          })\n• Active Set Progress: ${ids.length} / ${adminSetRules.targetSetSize} questions${
            ids.length > 0
              ? ` (${ids[0]}–${ids[ids.length - 1]} in ${activeAcc?.topic})`
              : ""
          }\n• Next Unique Question_ID: ${
            ids.length > 0
              ? getNextSequentialStartId(ids[ids.length - 1])
              : adminSetRules.nextGlobalStartId
          }`
        );
      }
      return null;
    }

    // Strict No-Delete / No-Admin-Override Guard for Contributors in Telegram
    const adminOnlyCommands = new Set([
      "/setsize",
      "/lockset",
      "/resetset",
      "/clear",
      "/topic",
      "/difficulty",
      "/startid",
      "/export",
      "/finish",
      "/flush",
    ]);
    if (isContributor && adminOnlyCommands.has(cmd)) {
      if (sendAck) {
        await sendTelegramMessage(
          botToken,
          chatId,
          `🔒 Restricted: Contributors cannot delete, reset, change set size, or switch to unassigned topics.\n\nUse /mytopics to view your assigned chapter, or /report <reason> to ask Admin to fix or reopen a chapter.`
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
          portalUser: linkedPortalUser,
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
          `🗑️ Cleared active partial set buffer. Next upload will start cleanly at ${adminSetRules.nextGlobalStartId}.`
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

type AuthedRequest = express.Request & {
  authUser?: SafePortalUser;
  authSource?: "firebase" | "legacy";
};

const BOOTSTRAPPED_ADMIN_EMAIL = "dr.fredibar@gmail.com";

function loadFirebaseWebApiKey(): string {
  try {
    const cfgPath = path.join(__dirname, "firebase-applet-config.json");
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8")) as {
        apiKey?: string;
      };
      if (parsed?.apiKey && typeof parsed.apiKey === "string") {
        return parsed.apiKey.trim();
      }
    }
  } catch {
    // non-fatal
  }
  return "";
}

const FIREBASE_WEB_API_KEY = loadFirebaseWebApiKey();
const firebaseTokenCache = new Map<
  string,
  { user: SafePortalUser; expiresAt: number }
>();

async function verifyFirebaseIdToken(
  idToken: string
): Promise<SafePortalUser | null> {
  if (!FIREBASE_WEB_API_KEY || !idToken || idToken.length < 40) return null;
  const cacheKey = crypto.createHash("sha256").update(idToken).digest("hex");
  const now = Date.now();
  const cached = firebaseTokenCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.user;
  }

  try {
    const response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(
        FIREBASE_WEB_API_KEY
      )}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!response.ok) return null;
    const data = (await response.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        displayName?: string;
        disabled?: boolean;
      }>;
    };
    const fbUser = data.users?.[0];
    if (!fbUser || !fbUser.localId || fbUser.disabled || !fbUser.emailVerified) {
      return null;
    }

    const email = (fbUser.email || "").trim().toLowerCase();
    const rawUsername = (email.split("@")[0] || fbUser.displayName || "member")
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, "")
      .slice(0, 44);
    const username =
      rawUsername.length >= 2
        ? rawUsername
        : `user_${fbUser.localId.slice(0, 8).toLowerCase()}`;

    const safeUser: SafePortalUser = {
      id: fbUser.localId,
      username,
      displayName: (fbUser.displayName || username).trim().slice(0, 80),
      role: email === BOOTSTRAPPED_ADMIN_EMAIL ? "admin" : "contributor",
      telegramLinkCode: "",
      active: true,
      createdAt: new Date().toISOString(),
    };

    if (firebaseTokenCache.size > 200) {
      firebaseTokenCache.clear();
    }
    firebaseTokenCache.set(cacheKey, {
      user: safeUser,
      expiresAt: now + 5 * 60 * 1000,
    });
    return safeUser;
  } catch {
    return null;
  }
}

function extractBearerToken(req: express.Request): string | null {
  const header = req.header("authorization") || "";
  if (!header.toLowerCase().startsWith("bearer ")) return null;
  return header.slice(7).trim() || null;
}

async function requireAuth(
  req: AuthedRequest,
  res: express.Response,
  next: express.NextFunction
): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: "Sign in required." });
    return;
  }
  const legacyUser = verifySessionToken(token);
  if (legacyUser) {
    req.authUser = legacyUser;
    req.authSource = "legacy";
    next();
    return;
  }
  const firebaseUser = await verifyFirebaseIdToken(token);
  if (firebaseUser) {
    req.authUser = firebaseUser;
    req.authSource = "firebase";
    next();
    return;
  }
  res
    .status(401)
    .json({ error: "Session expired or invalid. Please sign in again." });
}

function requireAdmin(
  req: AuthedRequest,
  res: express.Response,
  next: express.NextFunction
): void {
  if (!req.authUser || req.authUser.role !== "admin") {
    res.status(403).json({
      error: "Admin permission required. Contributors cannot perform this action.",
    });
    return;
  }
  next();
}

async function detectTelegramBotUsername(): Promise<void> {
  if (!hasTelegramToken()) return;
  try {
    const botToken = process.env.TELEGRAM_BOT_TOKEN!.trim();
    const r = await fetch(`https://api.telegram.org/bot${botToken}/getMe`);
    const j = (await r.json()) as {
      ok?: boolean;
      result?: { username?: string };
    };
    if (r.ok && j.ok && j.result?.username) {
      detectedBotUsername = j.result.username;
    }
  } catch {
    // non-fatal
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "50mb" }));
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    next();
  });

  // Portal-only workflow (Gemini / OpenAI): Telegram auto-polling disabled.

  // =========================================================================
  // AUTHENTICATION & FIRST-RUN ADMIN SETUP ROUTES
  // =========================================================================

  app.get("/api/auth/status", (_req, res) => {
    res.json({
      needsAdminSetup: needsFirstRunAdminSetup(),
      envAdminPasscodeConfigured: hasEnvAdminPasscode(),
    });
  });

  app.post("/api/auth/setup-admin", (req, res) => {
    try {
      const { username, displayName, password, telegramChatId } = req.body as {
        username?: string;
        displayName?: string;
        password?: string;
        telegramChatId?: string;
      };
      const adminUser = claimFirstRunAdmin({
        username: username || "admin",
        displayName: displayName || "Portal Admin",
        password: password || "",
        telegramChatId,
      });
      const token = issueSessionToken(adminUser);
      recordActivityLog({
        user: adminUser,
        action: "login",
        summary: `Initialized first-run Admin account (@${adminUser.username}) and signed in`,
      });
      res.status(201).json({ ok: true, token, user: adminUser });
    } catch (error: unknown) {
      const msg = formatCleanApiError(error);
      res.status(msg.includes("already configured") ? 409 : 400).json({ error: msg });
    }
  });

  app.post("/api/auth/login", (req, res) => {
    const { username, password } = req.body as {
      username?: string;
      password?: string;
    };
    const user = authenticateUser(username || "", password || "");
    if (!user) {
      res.status(401).json({ error: "Invalid username or password." });
      return;
    }
    const token = issueSessionToken(user);
    recordActivityLog({
      user,
      action: "login",
      summary: `${user.displayName} (@${user.username}) signed into the portal`,
    });
    res.json({ ok: true, token, user });
  });

  app.post("/api/auth/logout", (req, res) => {
    const token = extractBearerToken(req);
    if (token) {
      const user = verifySessionToken(token);
      if (user) {
        recordActivityLog({
          user,
          action: "logout",
          summary: `${user.displayName} (@${user.username}) signed out`,
        });
      }
      revokeSessionToken(token);
    }
    res.json({ ok: true });
  });

  app.get("/api/auth/me", requireAuth, (req: AuthedRequest, res) => {
    syncStoreFromDiskIfChanged();
    syncArchivesFromDiskIfChanged();
    syncWorkspaceDraftsFromDiskIfChanged();
    const user = req.authUser!;
    const settings = getPortalSettings();
    const activeAssignments =
      user.role === "admin"
        ? listAssignments({ status: "assigned" })
        : getActiveAssignedTopicsForUser(user.id);
    const completedAssignments =
      user.role === "admin"
        ? listAssignments({ status: "completed" })
        : listAssignments({ userId: user.id, status: "completed" });
    const issueRequests =
      user.role === "admin"
        ? listIssueRequests()
        : listIssueRequests({ userId: user.id });
    const ownDrafts = workspaceDrafts
      .filter((d) => user.role === "admin" || d.userId === user.id)
      .map(({ questions: _q, svgs: _s, ...meta }) => meta);

    res.json({
      user,
      activeAssignments,
      completedAssignments,
      issueRequests,
      workspaceDrafts: ownDrafts,
      portalSettings: {
        botUsername: settings.botUsername || detectedBotUsername || "",
        adminTelegramConfigured: Boolean(settings.adminTelegramChatId),
        adminTelegramChatId:
          user.role === "admin" ? settings.adminTelegramChatId : undefined,
      },
      adminSetRules,
    });
  });

  // =========================================================================
  // ADMIN TEAM, TOPIC ASSIGNMENT & CHAPTER ISSUE MANAGEMENT ROUTES
  // =========================================================================

  app.get(
    "/api/admin/overview",
    requireAuth,
    requireAdmin,
    (_req: AuthedRequest, res) => {
      syncStoreFromDiskIfChanged();
      syncArchivesFromDiskIfChanged();
      syncWorkspaceDraftsFromDiskIfChanged();
      const settings = getPortalSettings();
      res.json({
        users: listAllUsers(),
        assignments: listAssignments(),
        issueRequests: listIssueRequests(),
        activityLogs: listActivityLogs(300),
        archives: generatedArchives.map(
          ({ xlsxBase64: _x, zipBase64: _z, questions: _q, svgs: _s, ...meta }) =>
            meta
        ),
        workspaceDrafts: workspaceDrafts.map(
          ({ questions: _q, svgs: _s, ...meta }) => meta
        ),
        portalSettings: {
          adminTelegramChatId: settings.adminTelegramChatId,
          botUsername: settings.botUsername || detectedBotUsername || "",
        },
        adminSetRules,
      });
    }
  );

  app.get(
    "/api/admin/activity-logs",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      const limit = Number(req.query.limit) || 300;
      res.json({ activityLogs: listActivityLogs(limit) });
    }
  );

  app.delete(
    "/api/admin/activity-logs",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      clearActivityLogs();
      recordActivityLog({
        user: req.authUser!,
        action: "rules_updated",
        summary: "Cleared previous activity log history",
      });
      res.json({ ok: true, activityLogs: listActivityLogs(300) });
    }
  );

  // POST /api/activity/log — authenticated client-side activity reporting (e.g. pasted image, removed file, deleted question)
  const CLIENT_ALLOWED_LOG_ACTIONS = new Set<ActivityLogAction>([
    "file_pasted",
    "file_uploaded",
    "file_removed",
    "question_deleted",
  ]);
  app.post("/api/activity/log", requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const { action, summary, chapter, details } = req.body as {
      action?: ActivityLogAction;
      summary?: string;
      chapter?: string;
      details?: string;
    };
    if (!action || !CLIENT_ALLOWED_LOG_ACTIONS.has(action)) {
      res.status(400).json({ error: "Unsupported activity action." });
      return;
    }
    if (!summary || !String(summary).trim()) {
      res.status(400).json({ error: "Activity summary is required." });
      return;
    }
    const entry = recordActivityLog({
      user,
      action,
      summary: String(summary).trim(),
      chapter: chapter ? String(chapter).trim() : undefined,
      details: details ? String(details).trim() : undefined,
    });
    res.status(201).json({ ok: true, entry });
  });

  app.post(
    "/api/admin/users",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      try {
        const { username, displayName, password, telegramChatId } = req.body as {
          username?: string;
          displayName?: string;
          password?: string;
          telegramChatId?: string;
        };
        const created = createContributorUser({
          username: username || "",
          displayName: displayName || "",
          password: password || "",
          telegramChatId,
        });
        recordActivityLog({
          user: req.authUser!,
          action: "user_created",
          summary: `Created contributor account ${created.displayName} (@${created.username})`,
        });
        res.status(201).json({ ok: true, user: created });
      } catch (error: unknown) {
        res.status(400).json({ error: formatCleanApiError(error) });
      }
    }
  );

  app.patch(
    "/api/admin/users/:id",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      try {
        const { displayName, telegramChatId, password, active } = req.body as {
          displayName?: string;
          telegramChatId?: string;
          password?: string;
          active?: boolean;
        };
        const updated = updateUserDetails(req.params.id, {
          displayName,
          telegramChatId,
          password,
          active,
        });
        recordActivityLog({
          user: req.authUser!,
          action: "user_updated",
          summary: `Updated account details for ${updated.displayName} (@${updated.username})`,
        });
        res.json({ ok: true, user: updated });
      } catch (error: unknown) {
        res.status(400).json({ error: formatCleanApiError(error) });
      }
    }
  );

  app.delete(
    "/api/admin/users/:id",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      try {
        const removed = deleteContributorUser(req.params.id);
        recordActivityLog({
          user: req.authUser!,
          action: "user_deleted",
          summary: `Deleted contributor account ${removed.displayName} (@${removed.username})`,
        });
        res.json({ ok: true });
      } catch (error: unknown) {
        res.status(400).json({ error: formatCleanApiError(error) });
      }
    }
  );

  app.post(
    "/api/admin/assignments",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      try {
        const { userId, topic, difficultyMode, languageMode, targetSetSize } =
          req.body as {
            userId?: string;
            topic?: ApprovedTopic;
            difficultyMode?: DifficultyMode;
            languageMode?: "en" | "en+hi";
            targetSetSize?: number;
          };
        const assignment = createTopicAssignment({
          userId: userId || "",
          topic: topic as ApprovedTopic,
          difficultyMode: difficultyMode || "Easy",
          languageMode: languageMode || "en",
          targetSetSize: targetSetSize || adminSetRules.targetSetSize,
          assignedBy: req.authUser!.username,
        });

        recordActivityLog({
          user: req.authUser!,
          action: "chapter_assigned",
          chapter: assignment.topic,
          summary: `Assigned "${assignment.topic}" to ${assignment.displayName} (@${assignment.username})`,
          details: `${assignment.difficultyMode} · Fixed ${assignment.targetSetSize} Qs · ${assignment.languageMode}`,
        });

        res.status(201).json({ ok: true, assignment });
      } catch (error: unknown) {
        res.status(400).json({ error: formatCleanApiError(error) });
      }
    }
  );

  // POST /api/assignments — Contributors can create/assign a chapter to themselves (Admin can assign to any user)
  app.post("/api/assignments", requireAuth, (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const { userId, topic, difficultyMode, languageMode, targetSetSize } =
        req.body as {
          userId?: string;
          topic?: ApprovedTopic;
          difficultyMode?: DifficultyMode;
          languageMode?: "en" | "en+hi";
          targetSetSize?: number;
        };

      const targetUserId =
        user.role === "admin" && userId ? userId : user.id;

      const assignment = createTopicAssignment({
        userId: targetUserId,
        topic: topic as ApprovedTopic,
        difficultyMode: difficultyMode || "Easy",
        languageMode: languageMode || "en",
        targetSetSize: Math.max(
          1,
          Math.min(200, Math.round(Number(targetSetSize) || adminSetRules.targetSetSize))
        ),
        assignedBy: user.username,
      });

      recordActivityLog({
        user,
        action: "chapter_assigned",
        chapter: assignment.topic,
        summary: `Created chapter "${assignment.topic}" for ${assignment.displayName}`,
        details: `${assignment.difficultyMode} · Fixed ${assignment.targetSetSize} Qs · ${assignment.languageMode}`,
      });

      res.status(201).json({ ok: true, assignment });
    } catch (error: unknown) {
      res.status(400).json({ error: formatCleanApiError(error) });
    }
  });

  // POST /api/admin/assignments/bulk — Admin bulk-assigns multiple chapters to one or more contributors
  app.post(
    "/api/admin/assignments/bulk",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      try {
        const {
          userId,
          userIds,
          topics,
          difficultyMode,
          languageMode,
          targetSetSize,
        } = req.body as {
          userId?: string;
          userIds?: string[];
          topics?: ApprovedTopic[];
          difficultyMode?: DifficultyMode;
          languageMode?: "en" | "en+hi";
          targetSetSize?: number;
        };

        const resolvedUserIds =
          Array.isArray(userIds) && userIds.length > 0
            ? userIds
            : userId
            ? [userId]
            : [];

        const result = createBulkTopicAssignments({
          userIds: resolvedUserIds,
          topics: Array.isArray(topics) ? topics : [],
          difficultyMode: difficultyMode || "Easy",
          languageMode: languageMode || "en",
          targetSetSize: Math.max(
            1,
            Math.min(
              200,
              Math.round(Number(targetSetSize) || adminSetRules.targetSetSize)
            )
          ),
          assignedBy: req.authUser!.username,
        });

        const uniqueTopics = Array.from(new Set(result.created.map((a) => a.topic)));
        const uniqueUsers = Array.from(
          new Set(result.created.map((a) => `${a.displayName} (@${a.username})`))
        );
        recordActivityLog({
          user: req.authUser!,
          action: "chapter_bulk_assigned",
          chapter:
            uniqueTopics.length === 1
              ? uniqueTopics[0]
              : `${uniqueTopics.length} chapters`,
          summary: `Bulk assigned ${result.created.length} chapter(s) to ${uniqueUsers.join(", ")}`,
          details: `${uniqueTopics.slice(0, 6).join(", ")}${
            uniqueTopics.length > 6 ? ` +${uniqueTopics.length - 6} more` : ""
          }`,
        });

        res.status(201).json({
          ok: true,
          assignments: result.created,
          createdCount: result.created.length,
          skipped: result.skipped,
        });
      } catch (error: unknown) {
        res.status(400).json({ error: formatCleanApiError(error) });
      }
    }
  );

  // POST /api/assignments/bulk — Contributors bulk-assign multiple chapters to themselves (Admin can pass userIds)
  app.post("/api/assignments/bulk", requireAuth, (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const { userIds, topics, difficultyMode, languageMode, targetSetSize } =
        req.body as {
          userIds?: string[];
          topics?: ApprovedTopic[];
          difficultyMode?: DifficultyMode;
          languageMode?: "en" | "en+hi";
          targetSetSize?: number;
        };

      const targetUserIds =
        user.role === "admin" && Array.isArray(userIds) && userIds.length > 0
          ? userIds
          : [user.id];

      const result = createBulkTopicAssignments({
        userIds: targetUserIds,
        topics: Array.isArray(topics) ? topics : [],
        difficultyMode: difficultyMode || "Easy",
        languageMode: languageMode || "en",
        targetSetSize: Math.max(
          1,
          Math.min(
            200,
            Math.round(Number(targetSetSize) || adminSetRules.targetSetSize)
          )
        ),
        assignedBy: user.username,
      });

      const uniqueTopics = Array.from(new Set(result.created.map((a) => a.topic)));
      recordActivityLog({
        user,
        action: "chapter_bulk_assigned",
        chapter:
          uniqueTopics.length === 1
            ? uniqueTopics[0]
            : `${uniqueTopics.length} chapters`,
        summary: `Added ${result.created.length} chapter(s) to queue`,
        details: `${uniqueTopics.slice(0, 6).join(", ")}${
          uniqueTopics.length > 6 ? ` +${uniqueTopics.length - 6} more` : ""
        }`,
      });

      res.status(201).json({
        ok: true,
        assignments: result.created,
        createdCount: result.created.length,
        skipped: result.skipped,
      });
    } catch (error: unknown) {
      res.status(400).json({ error: formatCleanApiError(error) });
    }
  });

  // DELETE /api/assignments/:id — Users can delete their own chapter assignment (Admin can delete any)
  app.delete("/api/assignments/:id", requireAuth, (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const removed = removeAssignmentForUser(req.params.id, user);
      recordActivityLog({
        user,
        action: "chapter_deleted",
        chapter: removed.topic,
        summary: `Deleted chapter "${removed.topic}" (${removed.difficultyMode} · Fixed ${removed.targetSetSize} Qs)`,
        details:
          removed.userId !== user.id
            ? `Previously assigned to ${removed.displayName} (@${removed.username})`
            : undefined,
      });
      res.json({ ok: true, removed });
    } catch (error: unknown) {
      const msg = formatCleanApiError(error);
      res.status(msg.includes("only delete your own") ? 403 : 400).json({ error: msg });
    }
  });

  app.post(
    "/api/admin/assignments/:id/reopen",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      try {
        const updated = reopenAssignmentByAdmin(req.params.id);
        recordActivityLog({
          user: req.authUser!,
          action: "chapter_reopened",
          chapter: updated.topic,
          summary: `Reopened "${updated.topic}" for ${updated.displayName} (@${updated.username})`,
        });
        res.json({ ok: true, assignment: updated });
      } catch (error: unknown) {
        res.status(400).json({ error: formatCleanApiError(error) });
      }
    }
  );

  app.delete(
    "/api/admin/assignments/:id",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      try {
        const removed = removeAssignmentByAdmin(req.params.id);
        recordActivityLog({
          user: req.authUser!,
          action: "chapter_deleted",
          chapter: removed.topic,
          summary: `Removed assignment "${removed.topic}" from ${removed.displayName} (@${removed.username})`,
        });
        res.json({ ok: true });
      } catch (error: unknown) {
        res.status(400).json({ error: formatCleanApiError(error) });
      }
    }
  );

  app.post(
    "/api/admin/issue-requests/:id/resolve",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      try {
        const { action, newTopic, adminNote } = req.body as {
          action?: "reopen" | "reassign" | "resolve";
          newTopic?: ApprovedTopic;
          adminNote?: string;
        };
        const result = resolveIssueRequest({
          requestId: req.params.id,
          action: action || "resolve",
          newTopic,
          adminNote,
          adminUsername: req.authUser!.username,
          defaultTargetSetSize: adminSetRules.targetSetSize,
        });

        recordActivityLog({
          user: req.authUser!,
          action: "issue_resolved",
          chapter: result.updatedAssignment?.topic || result.request.topic,
          summary: `Resolved issue (${action || "resolve"}) for ${result.request.displayName} on "${result.request.topic}"`,
          details: adminNote ? `Note: ${adminNote}` : undefined,
        });

        res.json({ ok: true, ...result });
      } catch (error: unknown) {
        res.status(400).json({ error: formatCleanApiError(error) });
      }
    }
  );

  app.post(
    "/api/admin/portal-settings",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      try {
        const { adminTelegramChatId, botUsername } = req.body as {
          adminTelegramChatId?: string;
          botUsername?: string;
        };
        const settings = updatePortalSettings({
          adminTelegramChatId,
          botUsername,
        });
        res.json({
          ok: true,
          portalSettings: {
            adminTelegramChatId: settings.adminTelegramChatId,
            botUsername: settings.botUsername || detectedBotUsername || "",
          },
        });
      } catch (error: unknown) {
        res.status(400).json({ error: formatCleanApiError(error) });
      }
    }
  );

  // =========================================================================
  // CHAPTER ISSUE REQUEST ROUTES (CONTRIBUTORS + ADMIN)
  // =========================================================================

  app.get("/api/issue-requests", requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const requests =
      user.role === "admin"
        ? listIssueRequests()
        : listIssueRequests({ userId: user.id });
    res.json({ issueRequests: requests });
  });

  app.post("/api/issue-requests", requireAuth, (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const { assignmentId, topic, issueType, requestedTopic, reason } =
        req.body as {
          assignmentId?: string;
          topic?: ApprovedTopic;
          issueType?: IssueType;
          requestedTopic?: ApprovedTopic;
          reason?: string;
        };
      const created = createIssueRequest({
        user,
        assignmentId,
        topic: topic as ApprovedTopic,
        issueType: issueType || "wrong_chapter",
        requestedTopic,
        reason: reason || "",
      });

      recordActivityLog({
        user,
        action: "issue_reported",
        chapter: created.topic,
        summary: `Reported chapter issue (${created.issueType.replace(/_/g, " ")}) on "${created.topic}"`,
        details: created.reason,
      });

      res.status(201).json({ ok: true, issueRequest: created });
    } catch (error: unknown) {
      res.status(400).json({ error: formatCleanApiError(error) });
    }
  });

  // =========================================================================
  // PROVIDER & EXTRACTION ROUTES (AUTHENTICATED + TOPIC-ENFORCED)
  // =========================================================================

  // GET /api/health — lightweight readiness & non-secret config check
  app.get("/api/health", (_req, res) => {
    const distIndex = path.resolve(__dirname, "dist", "index.html");
    res.json({
      ok: true,
      mode: process.env.NODE_ENV === "production" ? "production" : "development",
      distBuilt: fs.existsSync(distIndex),
      env: {
        geminiConfigured: hasGeminiKey(),
        openaiConfigured: hasOpenAiKey(),
        adminPasscodeConfigured: hasEnvAdminPasscode(),
        appUrlConfigured: Boolean(getConfiguredAppUrl()),
      },
    });
  });

  // GET /api/app-version — zero-cache build version stamp for automatic client refresh prompts
  const serverStartedAt = new Date().toISOString();
  app.get("/api/app-version", (_req, res) => {
    res.setHeader(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, proxy-revalidate"
    );
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");

    const mode =
      process.env.NODE_ENV === "production" ? "production" : "development";
    if (mode !== "production") {
      res.json({
        buildId: "dev",
        builtAt: serverStartedAt,
        mode,
      });
      return;
    }

    const versionFile = path.resolve(__dirname, "dist", "version.json");
    try {
      if (fs.existsSync(versionFile)) {
        const parsed = JSON.parse(fs.readFileSync(versionFile, "utf-8"));
        if (parsed && typeof parsed.buildId === "string" && parsed.buildId) {
          res.json({
            buildId: parsed.buildId,
            builtAt:
              typeof parsed.builtAt === "string"
                ? parsed.builtAt
                : serverStartedAt,
            mode,
          });
          return;
        }
      }
    } catch {
      // fall through to mtime fallback
    }

    const distIndex = path.resolve(__dirname, "dist", "index.html");
    let fallbackId = `prod-${serverStartedAt}`;
    try {
      if (fs.existsSync(distIndex)) {
        const stat = fs.statSync(distIndex);
        fallbackId = `prod-${Math.floor(stat.mtimeMs)}`;
      }
    } catch {
      // ignore
    }
    res.json({
      buildId: fallbackId,
      builtAt: serverStartedAt,
      mode,
    });
  });

  // GET /api/providers — returns boolean readiness flags only (never exposes keys/tokens)
  app.get("/api/providers", requireAuth, (req: AuthedRequest, res) => {
    const appUrl = getConfiguredAppUrl();
    const user = req.authUser!;
    const visibleInboxCount =
      user.role === "admin"
        ? telegramInbox.length
        : user.telegramChatId
        ? telegramInbox.filter((i) => i.chatId === user.telegramChatId).length
        : 0;
    res.json({
      geminiConfigured: hasGeminiKey(),
      openaiConfigured: hasOpenAiKey(),
      telegramConfigured: hasTelegramToken(),
      telegramAutoPolling: false,
      lastPollAt,
      webhookSecretConfigured: !isPlaceholderEnvValue(
        process.env.TELEGRAM_WEBHOOK_SECRET
      ),
      webhookEndpoint: appUrl
        ? `${appUrl}/api/telegram/webhook`
        : "/api/telegram/webhook",
      inboxCount: visibleInboxCount,
      botUsername: getPortalSettings().botUsername || detectedBotUsername || "",
    });
  });

  // POST /api/extract-questions
  // Universal PDF/Image(s) & Text -> 21-Column JEE Main Physics MCQs + Standalone SVGs
  app.post(
    "/api/extract-questions",
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.authUser!;
        const {
          files,
          fileBase64,
          mimeType,
          rawText,
          course,
          subject,
          topic,
          autoDetectTopic = false,
          difficultyMode,
          languageMode = "en",
          startId = "Q001",
          provider = "auto",
          expectedCount,
        } = req.body as {
          files?: Array<{ base64: string; mimeType: string; name?: string }>;
          fileBase64?: string;
          mimeType?: string;
          rawText?: string;
          course?: string;
          subject?: string;
          topic: string;
          autoDetectTopic?: boolean;
          difficultyMode: string;
          languageMode?: "en" | "en+hi";
          startId?: string;
          provider?: AiProviderChoice;
          expectedCount?: number;
        };

        // STRICT: Preserve the EXACT chapter/topic, course, subject, and difficulty selected by the operator.
        // NEVER fuzzy-match or auto-detect a different chapter (e.g., never rewrite to "Sets, Relations and Functions").
        const cleanRequestedTopic = String(topic || "").trim().slice(0, 120);
        if (cleanRequestedTopic.length < 2) {
          res.status(400).json({
            error:
              "Please select a chapter/topic before running question extraction.",
          });
          return;
        }
        let enforcedTopic: ApprovedTopic = cleanRequestedTopic;
        const enforcedCourse =
          typeof course === "string" && course.trim().length >= 2
            ? course.trim().slice(0, 60)
            : "JEE Main";
        const enforcedSubject =
          typeof subject === "string" && subject.trim().length >= 2
            ? subject.trim().slice(0, 60)
            : getSubjectForTopic(enforcedTopic);
        const enforcedAutoDetect = false;
        const validDiffModes = new Set<DifficultyMode>([
          "Easy",
          "Medium",
          "Hard",
          "Mixed 20/60/20",
        ]);
        let enforcedDifficulty: DifficultyMode = validDiffModes.has(
          difficultyMode as DifficultyMode
        )
          ? (difficultyMode as DifficultyMode)
          : "Easy";
        let enforcedLanguage = languageMode;
        let enforcedExpectedCount =
          typeof expectedCount === "number" && expectedCount > 0
            ? Math.min(100, Math.round(expectedCount))
            : adminSetRules.targetSetSize;

        // For legacy local-auth sessions, enforce local assignment lookup while honoring operator difficulty.
        // For Firebase Auth sessions, Firestore rules & workspace state enforce chapter assignments.
        if (user.role === "contributor" && req.authSource !== "firebase") {
          const activeList = getActiveAssignedTopicsForUser(user.id);
          const matchedAssignment = activeList.find(
            (a) => a.topic === enforcedTopic
          );
          if (!matchedAssignment) {
            res.status(403).json({
              error:
                activeList.length === 0
                  ? "You have no active chapters yet. Create or assign a chapter in your panel above first."
                  : `You do not have "${enforcedTopic}" in your active chapters. Choose one of your active chapters (${activeList
                      .map((a) => a.topic)
                      .join(", ")}) or create/assign "${enforcedTopic}" first.`,
            });
            return;
          }
          enforcedTopic = matchedAssignment.topic;
          if (!validDiffModes.has(difficultyMode as DifficultyMode)) {
            enforcedDifficulty = matchedAssignment.difficultyMode;
          }
          enforcedLanguage = matchedAssignment.languageMode;
          enforcedExpectedCount =
            typeof expectedCount === "number" && expectedCount > 0
              ? Math.min(matchedAssignment.targetSetSize, Math.round(expectedCount))
              : matchedAssignment.targetSetSize;
        }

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
          course: enforcedCourse,
          subject: enforcedSubject,
          topic: enforcedTopic,
          autoDetectTopic: enforcedAutoDetect,
          difficultyMode: enforcedDifficulty,
          languageMode: enforcedLanguage,
          startId,
          provider,
          expectedCount: enforcedExpectedCount,
        });

        // STRICT POST-LOCK: Stamp exact Course, Subject, Topic, and Difficulty on every extracted row.
        // If operator selected Easy / Medium / Hard, NEVER allow mixed or AI-altered difficulties.
        const isFixedDifficulty =
          enforcedDifficulty === "Easy" ||
          enforcedDifficulty === "Medium" ||
          enforcedDifficulty === "Hard";
        const strictlyTaggedQuestions = (result.questions || []).map((q) => ({
          ...q,
          Course: enforcedCourse,
          Subject: enforcedSubject,
          Topic: enforcedTopic,
          Difficulty: isFixedDifficulty
            ? enforcedDifficulty
            : q.Difficulty === "Easy" ||
              q.Difficulty === "Medium" ||
              q.Difficulty === "Hard"
            ? q.Difficulty
            : "Medium",
        }));

        const uniqueExtractedCount = new Set(
          strictlyTaggedQuestions.map((q) => q.Question_ID)
        ).size;
        const svgCount = Array.isArray(result.svgs) ? result.svgs.length : 0;
        const sourceDesc =
          normalizedFiles.length > 0
            ? `${normalizedFiles.length} file(s): ${normalizedFiles
                .map((f) => f.name || f.mimeType)
                .slice(0, 3)
                .join(", ")}`
            : "pasted text";
        recordActivityLog({
          user,
          action: "questions_extracted",
          chapter: enforcedTopic,
          summary: `Extracted ${uniqueExtractedCount} question(s) & ${svgCount} SVG(s) via ${(result.usedProvider || provider).toUpperCase()}`,
          details: `Source: ${sourceDesc} · ${enforcedDifficulty} · ${enforcedLanguage}${
            result.passesRun && result.passesRun > 1
              ? ` · ${result.passesRun} scan passes`
              : ""
          }`,
        });

        res.json({
          ...result,
          detectedTopic: enforcedTopic,
          questions: strictlyTaggedQuestions,
          nextGlobalStartId: adminSetRules.nextGlobalStartId,
        });
      } catch (error: unknown) {
        res.status(503).json({ error: formatCleanApiError(error) });
      }
    }
  );

  // POST /api/verify-questions
  // Independent deep STEM answer-key, clean LaTeX explanation, and option-consistency auditor
  app.post(
    "/api/verify-questions",
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const {
          questions,
          course = "JEE Main",
          subject = "Physics",
          provider = "auto",
        } = req.body as {
          questions?: Array<Partial<QuestionRow>>;
          course?: string;
          subject?: string;
          provider?: AiProviderChoice;
        };

        if (!Array.isArray(questions) || questions.length === 0) {
          res.status(400).json({ error: "No questions provided to verify." });
          return;
        }
        if (questions.length > 60) {
          res.status(400).json({
            error: "Maximum 60 question rows can be audited at once.",
          });
          return;
        }

        // Normalize LaTeX + special formats first while strictly preserving Course/Subject/Topic/Difficulty
        const preNormalized = questions.map((q) => ({
          ...q,
          Question: normalizeSpecialQuestionFormat(String(q.Question || "")),
          Option_A: normalizeLatexMathText(String(q.Option_A || ""))
            .replace(/[\r\n\t]+/g, " ")
            .trim(),
          Option_B: normalizeLatexMathText(String(q.Option_B || ""))
            .replace(/[\r\n\t]+/g, " ")
            .trim(),
          Option_C: normalizeLatexMathText(String(q.Option_C || ""))
            .replace(/[\r\n\t]+/g, " ")
            .trim(),
          Option_D: normalizeLatexMathText(String(q.Option_D || ""))
            .replace(/[\r\n\t]+/g, " ")
            .trim(),
          Explanation: normalizeLatexMathText(String(q.Explanation || "")).trim(),
        }));

        const verified = await verifyExtractedQuestionsInBatches({
          questions: preNormalized,
          course: String(course || "JEE Main").trim().slice(0, 60),
          subject: String(subject || "Physics").trim().slice(0, 60),
          provider,
        });

        res.json({
          questions: verified.questions,
          updatedKeysCount: verified.updatedKeysCount,
          flaggedCount: verified.flaggedCount,
          usedProvider: verified.usedProvider,
        });
      } catch (error: unknown) {
        res.status(503).json({ error: formatCleanApiError(error) });
      }
    }
  );

  // POST /api/generate-svg
  app.post("/api/generate-svg", requireAuth, async (req: AuthedRequest, res) => {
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
Context: ${questionContext || "JEE Main Physics / Mathematics"}
Diagram Instructions: ${prompt}
Requirements:
- Valid standalone SVG (<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 380 220' width='380' height='220'>...</svg>)
- Soft shaded card backdrop (#ffffff to #f8fafc linearGradient, rounded rect rx='10', stroke='#cbd5e1')
- Accurate technical/mathematical symbols (coordinate axes with arrowheads, function graphs, conics, shaded regions, geometric shapes, 3D vectors, Venn diagrams, resistors, inductors, capacitors, batteries, diodes, crisp labels in Segoe UI/Georgia)
- Zero overlapping text, zero disconnected lines/wires.`,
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

      const respondWithSvgLog = (
        parsed: Record<string, unknown>,
        usedProvider: string
      ) => {
        recordActivityLog({
          user: req.authUser!,
          action: "svg_generated",
          summary: `Regenerated diagram SVG "${filename}" via ${usedProvider.toUpperCase()}`,
          details: prompt ? prompt.slice(0, 160) : undefined,
        });
        res.json({ ...parsed, usedProvider });
      };

      if (provider === "openai") {
        const parsed = await callOpenAiGenerateSvg({
          filename,
          prompt,
          questionContext,
        });
        respondWithSvgLog(parsed, "openai");
        return;
      }

      if (provider === "gemini") {
        const parsed = await runGeminiSvg();
        respondWithSvgLog(parsed, "gemini");
        return;
      }

      if (hasGeminiKey()) {
        try {
          const parsed = await runGeminiSvg();
          respondWithSvgLog(parsed, "gemini");
        } catch (geminiErr: unknown) {
          if (hasOpenAiKey()) {
            const parsed = await callOpenAiGenerateSvg({
              filename,
              prompt,
              questionContext,
            });
            respondWithSvgLog(parsed, "openai");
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
        respondWithSvgLog(parsed, "openai");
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

  // POST /api/telegram/webhook — receives real-time PDF/Photo/Text updates from Telegram (verified by webhook secret)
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

  // POST /api/telegram/setup-webhook — Admin only
  app.post(
    "/api/telegram/setup-webhook",
    requireAuth,
    requireAdmin,
    async (_req: AuthedRequest, res) => {
      try {
        const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
        if (!botToken || botToken === "MY_TELEGRAM_BOT_TOKEN") {
          res.status(400).json({
            error:
              "TELEGRAM_BOT_TOKEN is not set. Add your @BotFather token in Settings > Secrets first.",
          });
          return;
        }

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
            "Cleared stale webhook and activated 24/7 background polling + auto-reply (.xlsx + .zip).",
        });
      } catch (error: unknown) {
        res.status(500).json({ error: formatCleanApiError(error) });
      }
    }
  );

  // POST /api/telegram/sync — Authenticated (pulls updates)
  app.post(
    "/api/telegram/sync",
    requireAuth,
    async (_req: AuthedRequest, res) => {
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
    }
  );

  // GET /api/telegram/inbox — Admin sees all; Contributors see only their own linked Telegram chat uploads
  app.get("/api/telegram/inbox", requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const filtered =
      user.role === "admin"
        ? telegramInbox
        : user.telegramChatId
        ? telegramInbox.filter((i) => i.chatId === user.telegramChatId)
        : [];
    res.json({
      items: filtered.map(({ base64: _omit, extractedBundle, ...meta }) => ({
        ...meta,
        hasFile: Boolean(_omit),
        hasExtractedBundle: Boolean(extractedBundle),
        extractedQuestionCount: extractedBundle?.questions.length || 0,
        extractedSvgCount: extractedBundle
          ? Object.keys(extractedBundle.svgs).length
          : 0,
        extractedXlsxFilename: extractedBundle?.xlsxFilename || null,
      })),
    });
  });

  // GET /api/telegram/team-access — Admin only
  app.get(
    "/api/telegram/team-access",
    requireAuth,
    requireAdmin,
    (_req: AuthedRequest, res) => {
      const members = Array.from(runtimeAllowedTeam.values());
      res.json({
        restrictEnabled: teamRestrictEnabled,
        members,
        envString: members.map((m) => m.chatId).join(","),
      });
    }
  );

  // POST /api/telegram/team-access — Admin only
  app.post(
    "/api/telegram/team-access",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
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
    }
  );

  // GET /api/telegram/inbox/:id — Authenticated + ownership check
  app.get("/api/telegram/inbox/:id", requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const item = telegramInbox.find((x) => x.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: "Telegram upload item not found." });
      return;
    }
    if (user.role !== "admin" && item.chatId !== user.telegramChatId) {
      res.status(403).json({ error: "Access denied to another user's upload." });
      return;
    }
    res.json({ item });
  });

  // DELETE /api/telegram/inbox/:id — ADMIN ONLY (Contributors cannot delete!)
  app.delete(
    "/api/telegram/inbox/:id",
    requireAuth,
    requireAdmin,
    (req: AuthedRequest, res) => {
      const idx = telegramInbox.findIndex((x) => x.id === req.params.id);
      if (idx === -1) {
        res.status(404).json({ error: "Telegram upload item not found." });
        return;
      }
      telegramInbox.splice(idx, 1);
      res.json({ ok: true });
    }
  );

  // GET /api/admin-rules — returns rules, permitted accumulators, and permitted archives
  app.get("/api/admin-rules", requireAuth, (req: AuthedRequest, res) => {
    syncArchivesFromDiskIfChanged();
    const user = req.authUser!;
    const visibleAccumulators = Array.from(chatAccumulators.values())
      .filter((acc) => user.role === "admin" || acc.chatId === user.telegramChatId)
      .map((acc) => {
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

    const visibleArchives = generatedArchives.map(
      ({ xlsxBase64: _x, zipBase64: _z, questions: _q, svgs: _s, ...meta }) =>
        meta
    );

    res.json({
      adminSetRules,
      accumulators: visibleAccumulators,
      archives: visibleArchives,
    });
  });

  // POST /api/admin-rules — ADMIN ONLY
  app.post(
    "/api/admin-rules",
    requireAuth,
    requireAdmin,
    async (req: AuthedRequest, res) => {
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
            const linkedUser = getUserByTelegramChatId(acc.chatId);
            const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
            if (botToken && botToken !== "MY_TELEGRAM_BOT_TOKEN") {
              await finalizeAndSendTelegramBundle({
                botToken,
                chatId: acc.chatId,
                senderName: linkedUser?.displayName || `Chat ${acc.chatId}`,
                questions: acc.questions,
                svgs: acc.svgs,
                topic: acc.topic,
                difficultyMode: acc.difficultyMode,
                usedProvider: acc.usedProvider,
                portalUser: linkedUser,
              });
            } else {
              await createAndStoreArchiveBundle({
                questions: acc.questions,
                svgs: acc.svgs,
                topic: acc.topic,
                difficultyMode: acc.difficultyMode,
                source: "telegram",
                chatId: acc.chatId,
                createdByUserId: linkedUser?.id,
                createdByUsername: linkedUser?.username,
                createdByName: linkedUser?.displayName,
                sharedWithAdmin: true,
              });
            }
          }
        }

        saveArchivesToDisk();

        recordActivityLog({
          user: req.authUser!,
          action: "rules_updated",
          summary: `Updated set rules (Target ${adminSetRules.targetSetSize} Qs · Lock ${adminSetRules.lockSetSize ? "ON" : "OFF"} · Next ID ${adminSetRules.nextGlobalStartId})`,
        });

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
    }
  );

  // GET /api/archives — Scoped to Admin, creator, or archives explicitly shared with Admin
  app.get("/api/archives", requireAuth, (req: AuthedRequest, res) => {
    syncArchivesFromDiskIfChanged();
    const user = req.authUser!;
    const visible = generatedArchives.filter(
      (a) =>
        user.role === "admin" ||
        a.createdByUserId === user.id ||
        Boolean(a.sharedWithAdmin)
    );
    res.json({
      adminSetRules,
      archives: visible.map(
        ({ xlsxBase64: _x, zipBase64: _z, questions: _q, svgs: _s, ...meta }) =>
          meta
      ),
    });
  });

  // GET /api/archives/:id — Scoped to Admin, creator, or archives explicitly shared with Admin
  app.get("/api/archives/:id", requireAuth, (req: AuthedRequest, res) => {
    syncArchivesFromDiskIfChanged();
    const user = req.authUser!;
    const archive = generatedArchives.find((a) => a.id === req.params.id);
    if (!archive) {
      res.status(404).json({ error: "Generated archive bundle not found." });
      return;
    }
    if (
      user.role !== "admin" &&
      archive.createdByUserId !== user.id &&
      !archive.sharedWithAdmin
    ) {
      res.status(403).json({ error: "You do not have access to this archive." });
      return;
    }
    const mode = String(req.query.mode || "").trim().toLowerCase();
    if (mode === "xlsx" || mode === "zip" || mode === "both" || mode === "load") {
      const label =
        mode === "xlsx"
          ? archive.xlsxFilename
          : mode === "zip"
          ? archive.zipFilename
          : mode === "both"
          ? `${archive.xlsxFilename} + ${archive.zipFilename}`
          : `loaded ${archive.baseName} into workspace`;
      recordActivityLog({
        user: req.authUser!,
        action: "archive_downloaded",
        chapter: archive.topic,
        summary:
          mode === "load"
            ? `Loaded archived set "${archive.baseName}" into workspace`
            : `Downloaded ${label}`,
        details: `${archive.startId}–${archive.endId} (${archive.uniqueQuestionCount} Qs · ${archive.svgCount} SVGs)`,
      });
    }
    res.json({ archive });
  });

  // =========================================================================
  // LIVE CONTRIBUTOR WORKSPACE DRAFTS (IN-PROGRESS WORK SYNCED TO ADMIN PANEL)
  // =========================================================================

  app.get("/api/workspace-drafts", requireAuth, (req: AuthedRequest, res) => {
    syncWorkspaceDraftsFromDiskIfChanged();
    const user = req.authUser!;
    const visible = workspaceDrafts
      .filter((d) => user.role === "admin" || d.userId === user.id)
      .map(({ questions: _q, svgs: _s, ...meta }) => meta);
    res.json({ workspaceDrafts: visible });
  });

  app.get("/api/workspace-drafts/:id", requireAuth, (req: AuthedRequest, res) => {
    syncWorkspaceDraftsFromDiskIfChanged();
    const user = req.authUser!;
    const draft = workspaceDrafts.find((d) => d.id === req.params.id);
    if (!draft) {
      res.status(404).json({ error: "Workspace draft not found." });
      return;
    }
    if (user.role !== "admin" && draft.userId !== user.id) {
      res.status(403).json({ error: "You do not have access to this draft." });
      return;
    }
    res.json({ draft });
  });

  app.post("/api/workspace-drafts", requireAuth, (req: AuthedRequest, res) => {
    try {
      syncWorkspaceDraftsFromDiskIfChanged();
      const user = req.authUser!;
      const {
        assignmentId,
        topic,
        difficultyMode,
        targetSetSize,
        questions,
        svgs,
      } = req.body as {
        assignmentId?: string;
        topic?: ApprovedTopic;
        difficultyMode?: DifficultyMode;
        targetSetSize?: number;
        questions?: QuestionRow[];
        svgs?: Record<string, string>;
      };

      const resolvedTopic = matchApprovedTopicFuzzy(topic || "") || "Kinematics";
      const cleanAssignmentId =
        typeof assignmentId === "string" && assignmentId.trim()
          ? assignmentId.trim().slice(0, 80)
          : undefined;

      if (!Array.isArray(questions) || questions.length === 0) {
        clearWorkspaceDraftForUser(user.id, cleanAssignmentId, resolvedTopic);
        res.json({ ok: true, cleared: true });
        return;
      }

      const trimmedQuestions = questions.slice(0, 400);
      const uniqueIds = getUniqueQuestionIds(trimmedQuestions);
      const startId = uniqueIds[0] || "Q001";
      const endId = uniqueIds[uniqueIds.length - 1] || startId;
      const safeSvgs: Record<string, string> = {};
      if (svgs && typeof svgs === "object") {
        for (const [k, v] of Object.entries(svgs).slice(0, 400)) {
          if (typeof k === "string" && typeof v === "string") {
            safeSvgs[k] = v;
          }
        }
      }

      const nowIso = new Date().toISOString();
      const existingIdx = workspaceDrafts.findIndex(
        (d) =>
          d.userId === user.id &&
          ((cleanAssignmentId && d.assignmentId === cleanAssignmentId) ||
            d.topic === resolvedTopic)
      );

      const entry: WorkspaceDraftEntry = {
        id:
          existingIdx >= 0
            ? workspaceDrafts[existingIdx].id
            : `draft_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
        userId: user.id,
        username: user.username,
        displayName: user.displayName,
        assignmentId: cleanAssignmentId,
        topic: resolvedTopic,
        difficultyMode: difficultyMode || "Easy",
        startId,
        endId,
        uniqueQuestionCount: uniqueIds.length,
        targetSetSize: Math.max(
          1,
          Math.min(200, Math.round(Number(targetSetSize) || adminSetRules.targetSetSize))
        ),
        svgCount: Object.keys(safeSvgs).length,
        questions: trimmedQuestions,
        svgs: safeSvgs,
        updatedAt: nowIso,
      };

      if (existingIdx >= 0) {
        workspaceDrafts.splice(existingIdx, 1);
      }
      workspaceDrafts.unshift(entry);
      if (workspaceDrafts.length > MAX_WORKSPACE_DRAFTS) {
        workspaceDrafts.length = MAX_WORKSPACE_DRAFTS;
      }
      saveWorkspaceDraftsToDisk();

      const { questions: _q, svgs: _s, ...meta } = entry;
      res.json({ ok: true, draft: meta });
    } catch (error: unknown) {
      res.status(500).json({ error: formatCleanApiError(error) });
    }
  });

  app.delete(
    "/api/workspace-drafts/:id",
    requireAuth,
    (req: AuthedRequest, res) => {
      syncWorkspaceDraftsFromDiskIfChanged();
      const user = req.authUser!;
      const idx = workspaceDrafts.findIndex((d) => d.id === req.params.id);
      if (idx === -1) {
        res.status(404).json({ error: "Workspace draft not found." });
        return;
      }
      if (user.role !== "admin" && workspaceDrafts[idx].userId !== user.id) {
        res.status(403).json({ error: "You can only remove your own workspace draft." });
        return;
      }
      workspaceDrafts.splice(idx, 1);
      saveWorkspaceDraftsToDisk();
      res.json({ ok: true });
    }
  );

  // POST /api/archives/save — STRICT fixed assigned question count + STRICT chosen chapter + unique Question_IDs + auto-remove completed chapter
  app.post("/api/archives/save", requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const {
        questions,
        svgs,
        topic,
        difficultyMode,
        assignmentId,
        shareWithAdmin = true,
      } = req.body as {
        questions: QuestionRow[];
        svgs: Record<string, string>;
        topic: ApprovedTopic;
        difficultyMode: DifficultyMode;
        assignmentId?: string;
        shareWithAdmin?: boolean;
      };

      if (!Array.isArray(questions) || questions.length === 0) {
        res
          .status(400)
          .json({ error: "Cannot generate files from an empty question set." });
        return;
      }

      let resolvedTopic = String(topic || "").trim().slice(0, 120) || "Kinematics";
      let matchedAssignmentId = assignmentId;
      let requiredTargetCount = adminSetRules.lockSetSize
        ? adminSetRules.targetSetSize
        : 0;

      if (user.role === "contributor") {
        const activeList = getActiveAssignedTopicsForUser(user.id);
        const match =
          (assignmentId && activeList.find((a) => a.id === assignmentId)) ||
          activeList.find((a) => a.topic === resolvedTopic);
        if (!match) {
          res.status(403).json({
            error: `Chapter "${resolvedTopic}" is not currently in your active chapters (or was already completed and removed).`,
          });
          return;
        }
        matchedAssignmentId = match.id;
        resolvedTopic = match.topic;
        requiredTargetCount = match.targetSetSize;
      }

      // Count unique Question_IDs and STRICTLY block partial generation when below requiredTargetCount
      const orderedUniqueIds: string[] = [];
      for (const q of questions) {
        if (q.Question_ID && !orderedUniqueIds.includes(q.Question_ID)) {
          orderedUniqueIds.push(q.Question_ID);
        }
      }

      if (requiredTargetCount > 0 && orderedUniqueIds.length < requiredTargetCount) {
        const remaining = requiredTargetCount - orderedUniqueIds.length;
        res.status(400).json({
          error: `Cannot generate Excel & ZIP yet: only ${orderedUniqueIds.length} of ${requiredTargetCount} assigned questions collected for "${resolvedTopic}". Please upload ${remaining} more question(s) first.`,
        });
        return;
      }

      // If more than requiredTargetCount were uploaded, strictly package ONLY the exact fixed count
      let finalQuestions = questions;
      let finalSvgs = svgs || {};
      if (requiredTargetCount > 0 && orderedUniqueIds.length > requiredTargetCount) {
        const allowedIds = new Set(orderedUniqueIds.slice(0, requiredTargetCount));
        finalQuestions = questions.filter((q) => allowedIds.has(q.Question_ID));
        const trimmedSvgs: Record<string, string> = {};
        for (const [k, xml] of Object.entries(finalSvgs)) {
          if (
            Array.from(allowedIds).some((qid) =>
              k.toUpperCase().startsWith(qid.toUpperCase())
            )
          ) {
            trimmedSvgs[k] = xml;
          }
        }
        finalSvgs = trimmedSvgs;
      }

      // Strictly lock every question row's Topic (and fixed Difficulty if Easy/Medium/Hard)
      const isFixedDiff =
        difficultyMode === "Easy" ||
        difficultyMode === "Medium" ||
        difficultyMode === "Hard";
      finalQuestions = finalQuestions.map((q) => ({
        ...q,
        Topic: resolvedTopic,
        Difficulty: isFixedDiff ? difficultyMode : q.Difficulty,
      }));

      const { archive, nextStartId, completedAssignment } =
        await createAndStoreArchiveBundle({
          questions: finalQuestions,
          svgs: finalSvgs,
          topic: resolvedTopic,
          difficultyMode: difficultyMode || "Easy",
          source: "studio",
          createdByUserId: user.id,
          createdByUsername: user.username,
          createdByName: user.displayName,
          assignmentId: matchedAssignmentId,
          sharedWithAdmin: Boolean(shareWithAdmin),
        });

      recordActivityLog({
        user,
        action: "archive_created",
        chapter: archive.topic,
        summary: `Generated ${archive.xlsxFilename} & ${archive.zipFilename}`,
        details: `${archive.startId}–${archive.endId} · ${archive.uniqueQuestionCount} Qs · ${archive.svgCount} SVGs`,
      });

      if (completedAssignment) {
        recordActivityLog({
          user,
          action: "chapter_completed",
          chapter: completedAssignment.topic,
          summary: `Completed & auto-removed chapter "${completedAssignment.topic}" (${archive.startId}–${archive.endId})`,
        });
      }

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
          createdByUserId: archive.createdByUserId,
          createdByUsername: archive.createdByUsername,
          createdByName: archive.createdByName,
          sharedWithAdmin: archive.sharedWithAdmin,
          sharedAt: archive.sharedAt,
          xlsxBase64: archive.xlsxBase64,
          zipBase64: archive.zipBase64,
        },
        nextStartId,
        completedAssignment,
        forwardedToAdminTelegram: false,
        adminSetRules,
      });
    } catch (error: unknown) {
      res.status(500).json({ error: formatCleanApiError(error) });
    }
  });

  // POST /api/archives/:id/share — mark generated .xlsx + .zip bundle shared with Admin in Portal Archive
  app.post(
    "/api/archives/:id/share",
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const archive = generatedArchives.find((a) => a.id === req.params.id);
        if (!archive) {
          res.status(404).json({ error: "Archive bundle not found." });
          return;
        }
        archive.sharedWithAdmin = true;
        archive.sharedAt = new Date().toISOString();
        saveArchivesToDisk();

        recordActivityLog({
          user: req.authUser!,
          action: "archive_shared",
          chapter: archive.topic,
          summary: `Shared ${archive.baseName} with Admin`,
          details: `${archive.startId}–${archive.endId} (${archive.uniqueQuestionCount} Qs)`,
        });

        res.json({
          ok: true,
          sharedAt: archive.sharedAt,
          forwardedToAdminTelegram: false,
        });
      } catch (error: unknown) {
        res.status(500).json({ error: formatCleanApiError(error) });
      }
    }
  );

  // DELETE /api/archives/:id — Authenticated users (Admin & Contributors) can delete archive entries; every deletion is recorded in the Admin Activity Log
  app.delete("/api/archives/:id", requireAuth, (req: AuthedRequest, res) => {
    const idx = generatedArchives.findIndex((a) => a.id === req.params.id);
    if (idx === -1) {
      res.status(404).json({ error: "Archive entry not found." });
      return;
    }
    const [removed] = generatedArchives.splice(idx, 1);
    saveArchivesToDisk();

    recordActivityLog({
      user: req.authUser!,
      action: "archive_deleted",
      chapter: removed.topic,
      summary: `Deleted archive ${removed.xlsxFilename} & ${removed.zipFilename}`,
      details: `${removed.startId}–${removed.endId} (${removed.uniqueQuestionCount} Qs · Originally by ${removed.createdByName || removed.createdByUsername || "Portal"})`,
    });

    res.json({ ok: true });
  });

  // POST /api/telegram/send-bundle — pushes generated <BaseName>.xlsx and matching <BaseName>.zip to Telegram
  app.post(
    "/api/telegram/send-bundle",
    requireAuth,
    async (req: AuthedRequest, res) => {
      try {
        const user = req.authUser!;
        const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
        if (!botToken || botToken === "MY_TELEGRAM_BOT_TOKEN") {
          res.status(400).json({
            error: "TELEGRAM_BOT_TOKEN is not set in Settings > Secrets.",
          });
          return;
        }

        const {
          chatId,
          target,
          xlsxFilename,
          zipFilename,
          xlsxBase64,
          zipBase64,
          summaryText,
        } = req.body as {
          chatId?: string;
          target?: "admin" | "self";
          xlsxFilename: string;
          zipFilename?: string;
          xlsxBase64: string;
          zipBase64?: string;
          summaryText?: string;
        };

        let resolvedChatId = String(chatId || "").trim();
        if (target === "admin") {
          resolvedChatId = getPortalSettings().adminTelegramChatId?.trim() || "";
          if (!resolvedChatId) {
            res.status(400).json({
              error:
                "Admin has not configured their Telegram Chat ID yet. Your set is already shared in the Admin Web Portal!",
            });
            return;
          }
        } else if (user.role === "contributor") {
          // Contributors can only send to their own linked Telegram or to Admin
          resolvedChatId = user.telegramChatId || "";
          if (!resolvedChatId) {
            res.status(400).json({
              error:
                "Link your Telegram account first using /link <YOUR_CODE> in Telegram.",
            });
            return;
          }
        }

        if (!resolvedChatId || !/^-?\d+$/.test(resolvedChatId)) {
          res
            .status(400)
            .json({ error: "Valid numeric Telegram chatId required." });
          return;
        }
        if (
          user.role === "admin" &&
          target !== "admin" &&
          !isAllowedTelegramChat(resolvedChatId)
        ) {
          res
            .status(403)
            .json({ error: "Chat ID not permitted by allowlist." });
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
          resolvedChatId,
          safeXlsxName,
          Buffer.from(xlsxBase64, "base64"),
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          summaryText || `Generated ${safeXlsxName}`
        );

        if (zipBase64) {
          await sendTelegramDocumentBuffer(
            botToken,
            resolvedChatId,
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
    }
  );

  // Ensure unmatched /api/* endpoints return JSON 404 instead of SPA HTML
  app.all("/api/*", (_req, res) => {
    res.status(404).json({ error: "API route not found." });
  });

  const isProd = process.env.NODE_ENV === "production";
  const distPath = path.resolve(__dirname, "dist");
  const distIndexPath = path.join(distPath, "index.html");

  const mountStaticDist = (): boolean => {
    if (!fs.existsSync(distIndexPath)) {
      return false;
    }
    const setNoCacheHeaders = (res: express.Response) => {
      res.setHeader(
        "Cache-Control",
        "no-store, no-cache, must-revalidate, proxy-revalidate"
      );
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
    };

    // Content-hashed Vite JS/CSS bundles can be cached long-term safely
    const distAssetsPath = path.join(distPath, "assets");
    if (fs.existsSync(distAssetsPath)) {
      app.use(
        "/assets",
        express.static(distAssetsPath, {
          maxAge: isProd ? "365d" : 0,
          immutable: isProd,
        })
      );
    }

    // Serve other static files from dist/, never caching HTML or version.json
    app.use(
      express.static(distPath, {
        index: false,
        maxAge: isProd ? "10m" : 0,
        setHeaders: (res, filePath) => {
          if (
            filePath.endsWith(".html") ||
            filePath.endsWith("version.json")
          ) {
            setNoCacheHeaders(res);
          }
        },
      })
    );

    // SPA shell always served with no-store so Republished Shared App updates take effect immediately
    app.get("*", (_req, res) => {
      setNoCacheHeaders(res);
      res.sendFile(distIndexPath);
    });
    return true;
  };

  let servingMode = "production (dist/)";
  if (!isProd) {
    process.env.DISABLE_HMR = "true";
    try {
      const { createServer: createViteServer } = await import("vite");
      const vite = await createViteServer({
        server: { middlewareMode: true, hmr: false, watch: null },
        appType: "spa",
      });
      app.use(vite.middlewares);
      servingMode = "development (Vite middleware, HMR disabled)";
    } catch (viteErr) {
      console.warn(
        "[server] Vite middleware unavailable, falling back to dist/ static bundle:",
        viteErr instanceof Error ? viteErr.message : viteErr
      );
      if (!mountStaticDist()) {
        console.warn(
          "[server] dist/index.html not found. Run `npm run build` to build the frontend bundle."
        );
      } else {
        servingMode = "fallback static (dist/)";
      }
    }
  } else {
    if (!mountStaticDist()) {
      console.warn(
        "[server] Production mode active, but dist/index.html was not found. Run `npm run build` before starting."
      );
      app.get("*", (_req, res) => {
        res
          .status(503)
          .send(
            "Frontend build not found (dist/index.html missing). Run `npm run build` first."
          );
      });
      servingMode = "production (dist/ missing)";
    }
  }

  // In production/preview, honor process.env.PORT || 3000; in AI Studio dev container, keep port 3000
  const port = isProd ? Number(process.env.PORT) || 3000 : 3000;
  app.listen(port, "0.0.0.0", () => {
    console.log(
      `Server listening on http://0.0.0.0:${port} [${servingMode}]`
    );
    console.log(
      `Env readiness: GEMINI_API_KEY=${
        hasGeminiKey() ? "configured" : "missing/placeholder"
      }, OPENAI_API_KEY=${
        hasOpenAiKey() ? "configured" : "missing/placeholder"
      }, ADMIN_PASSCODE=${
        hasEnvAdminPasscode()
          ? "configured"
          : "not set (using local/first-run admin)"
      }, APP_URL=${getConfiguredAppUrl() ? "configured" : "not set"}, DATA_DIR=${dataDir}`
    );
  });
}

startServer().catch((err) => {
  console.error("[server] Fatal startup error:", err);
  process.exit(1);
});
