import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  FileUp,
  FolderArchive,
  ImagePlus,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  Send,
  Share2,
  Shield,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import {
  APPROVED_TOPICS,
  ApprovedTopic,
  buildColabPythonScript,
  buildMasterPrompt,
  DiagramFormat,
  DifficultyLevel,
  DifficultyMode,
  EXCEL_HEADERS,
  LanguageMode,
  PRESET_BATCHES,
  QuestionRow,
} from "./data/physicsPresets";
import {
  buildBundleBaseName,
  buildExcelWorkbookBase64,
  buildImagesZipBase64,
  buildTsvString,
  buildWorkbookFilename,
  buildZipFilename,
  downloadExcelWorkbook,
  downloadImagesZip,
  formatFilenameForMode,
  formatQuestionId,
  getNextSequentialId,
  getStartAndEndIds,
  parseQuestionId,
  resequenceDataset,
  sanitizeSvgXml,
  validateDataset,
} from "./utils/exportUtils";
import {
  ActivityLogAction,
  ActivityLogEntry,
  ChapterIssueRequest,
  PortalSettingsInfo,
  SafePortalUser,
  TopicAssignment,
} from "./types/portalAuth";
import { AuthGate } from "./components/AuthGate";
import { AdminTeamPanel } from "./components/AdminTeamPanel";
import { ContributorPanel } from "./components/ContributorPanel";

type ActiveTab =
  | "team-admin"
  | "grid"
  | "telegram"
  | "svg-studio"
  | "export-colab"
  | "master-prompt";

type AiProviderChoice = "auto" | "gemini" | "openai";

interface UploadedSourceFile {
  name: string;
  mimeType: string;
  base64: string;
}

interface ProviderStatus {
  geminiConfigured: boolean;
  openaiConfigured: boolean;
  telegramConfigured: boolean;
  telegramAutoPolling?: boolean;
  lastPollAt?: string | null;
  webhookSecretConfigured: boolean;
  webhookEndpoint: string;
  inboxCount: number;
}

interface TelegramInboxMeta {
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
  hasFile: boolean;
  autoReplyStatus?: "pending" | "accumulating" | "completed" | "failed";
  autoReplySummary?: string;
  hasExtractedBundle?: boolean;
  extractedQuestionCount?: number;
  extractedSvgCount?: number;
  extractedXlsxFilename?: string | null;
}

interface TeamMemberEntry {
  chatId: string;
  label: string;
  addedAt: string;
  source: "env" | "studio";
}

interface AdminSetRulesState {
  targetSetSize: number;
  lockSetSize: boolean;
  nextGlobalStartId: string;
}

interface TelegramAccumulatorSummary {
  chatId: string;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  setStartId: string;
  lastCollectedId: string;
  collectedCount: number;
  targetSetSize: number;
  remainingNeeded: number;
  svgCount: number;
  uploadCount: number;
  updatedAt: string;
}

interface GeneratedArchiveSummary {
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
  createdAt: string;
  source: "telegram" | "studio";
  chatId?: string;
  senderName?: string;
  createdByUserId?: string;
  createdByUsername?: string;
  createdByName?: string;
  sharedWithAdmin?: boolean;
  sharedAt?: string;
}

function parseCaptionHints(caption: string): {
  topic?: ApprovedTopic;
  difficultyMode?: DifficultyMode;
  startId?: string;
} {
  if (!caption.trim()) return {};
  const parts = caption
    .split(/[|,\n]/)
    .map((p) => p.trim())
    .filter(Boolean);

  const result: {
    topic?: ApprovedTopic;
    difficultyMode?: DifficultyMode;
    startId?: string;
  } = {};

  for (const part of parts) {
    const lower = part.toLowerCase();
    const matchedTopic = APPROVED_TOPICS.find(
      (t) => t.toLowerCase() === lower || t.toLowerCase().includes(lower)
    );
    if (matchedTopic && !result.topic) {
      result.topic = matchedTopic;
      continue;
    }
    if (lower === "easy") result.difficultyMode = "Easy";
    else if (lower === "medium") result.difficultyMode = "Medium";
    else if (lower === "hard") result.difficultyMode = "Hard";
    else if (lower.includes("mixed")) result.difficultyMode = "Mixed 20/60/20";
    else if (/^[A-Za-z]\d{2,4}$/.test(part)) {
      result.startId = part.toUpperCase();
    }
  }
  return result;
}

function triggerBase64Download(
  base64: string,
  filename: string,
  mimeType: string
) {
  const byteChars = atob(base64);
  const byteArrays = new Uint8Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) {
    byteArrays[i] = byteChars.charCodeAt(i);
  }
  const blob = new Blob([byteArrays], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function App() {
  // Multi-User Session Auth (Bearer token held strictly in JS memory, never localStorage)
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [needsAdminSetup, setNeedsAdminSetup] = useState<boolean>(false);
  const [envAdminPasscodeConfigured, setEnvAdminPasscodeConfigured] =
    useState<boolean>(false);
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<SafePortalUser | null>(null);

  // Role-Scoped Assignments, Chapter Issue Requests & Admin Team Overview
  const [activeAssignments, setActiveAssignments] = useState<TopicAssignment[]>(
    []
  );
  const [completedAssignments, setCompletedAssignments] = useState<
    TopicAssignment[]
  >([]);
  const [issueRequests, setIssueRequests] = useState<ChapterIssueRequest[]>([]);
  const [selectedAssignmentId, setSelectedAssignmentId] = useState<string>("");
  const [portalSettings, setPortalSettings] = useState<PortalSettingsInfo>({
    botUsername: "",
    adminTelegramConfigured: false,
    adminTelegramChatId: "",
  });
  const [adminUsers, setAdminUsers] = useState<SafePortalUser[]>([]);
  const [adminAssignments, setAdminAssignments] = useState<TopicAssignment[]>(
    []
  );
  const [adminActivityLogs, setAdminActivityLogs] = useState<
    ActivityLogEntry[]
  >([]);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState<boolean>(false);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);

  const isAdmin = currentUser?.role === "admin";
  const isContributor = currentUser?.role === "contributor";

  const [activeTab, setActiveTab] = useState<ActiveTab>("grid");
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    PRESET_BATCHES[0].id
  );

  // Section 1: Target Set Configuration & Admin Set Rules
  const [topic, setTopic] = useState<ApprovedTopic>(PRESET_BATCHES[0].topic);
  const [difficultyMode, setDifficultyMode] =
    useState<DifficultyMode>(PRESET_BATCHES[0].difficultyMode);
  const [languageMode, setLanguageMode] = useState<LanguageMode>("en");
  const [startId, setStartId] = useState<string>("Q001");
  const [diagramFormat, setDiagramFormat] = useState<DiagramFormat>("svg");
  const [aiProvider, setAiProvider] = useState<AiProviderChoice>("auto");
  const [lastUsedProvider, setLastUsedProvider] = useState<string | null>(null);

  // Admin Set Size & Multi-Upload Lock Rule (Default 20, Admin configurable to 30, etc.)
  const [targetSetSize, setTargetSetSize] = useState<number>(20);
  const [customSetSizeInput, setCustomSetSizeInput] = useState<string>("20");
  const [lockSetSize, setLockSetSize] = useState<boolean>(true);
  const [nextGlobalStartId, setNextGlobalStartId] = useState<string>("Q001");
  const [studioAccumulating, setStudioAccumulating] = useState<boolean>(false);
  const [accumulationNotice, setAccumulationNotice] = useState<string | null>(
    null
  );

  // Generated Sets Archive & Active Telegram Accumulators
  const [generatedArchives, setGeneratedArchives] = useState<
    GeneratedArchiveSummary[]
  >([]);
  const [telegramAccumulators, setTelegramAccumulators] = useState<
    TelegramAccumulatorSummary[]
  >([]);
  const [isSavingArchive, setIsSavingArchive] = useState<boolean>(false);

  // Server Provider & Telegram Status
  const [providerStatus, setProviderStatus] = useState<ProviderStatus>({
    geminiConfigured: true,
    openaiConfigured: false,
    telegramConfigured: false,
    webhookSecretConfigured: false,
    webhookEndpoint: "/api/telegram/webhook",
    inboxCount: 0,
  });

  // Telegram Inbox & Team Access States
  const [telegramItems, setTelegramItems] = useState<TelegramInboxMeta[]>([]);
  const [isSyncingTelegram, setIsSyncingTelegram] = useState<boolean>(false);
  const [isRegisteringWebhook, setIsRegisteringWebhook] =
    useState<boolean>(false);
  const [telegramNotice, setTelegramNotice] = useState<string | null>(null);
  const [telegramError, setTelegramError] = useState<string | null>(null);
  const [lastTelegramChatId, setLastTelegramChatId] = useState<string>("");
  const [isSendingToTelegram, setIsSendingToTelegram] =
    useState<boolean>(false);

  // Team Access Allowlist States
  const [teamRestrictEnabled, setTeamRestrictEnabled] =
    useState<boolean>(false);
  const [teamMembers, setTeamMembers] = useState<TeamMemberEntry[]>([]);
  const [teamEnvString, setTeamEnvString] = useState<string>("");
  const [newMemberChatId, setNewMemberChatId] = useState<string>("");
  const [newMemberLabel, setNewMemberLabel] = useState<string>("");

  // Active Dataset (21-column Question rows + standalone SVG map)
  const [questions, setQuestions] = useState<QuestionRow[]>(
    PRESET_BATCHES[0].questions
  );
  const [svgs, setSvgs] = useState<Record<string, string>>(
    PRESET_BATCHES[0].svgs
  );

  // Selection & Editing States
  const [selectedQid, setSelectedQid] = useState<string>("Q001");
  const [selectedSvgKey, setSelectedSvgKey] = useState<string>(
    Object.keys(PRESET_BATCHES[0].svgs)[0] || "Q007.svg"
  );
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [difficultyFilter, setDifficultyFilter] = useState<
    "ALL" | DifficultyLevel
  >("ALL");

  // Universal Multi-File PDF / Image Extraction States
  const [isExtracting, setIsExtracting] = useState<boolean>(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [rawPasteInput, setRawPasteInput] = useState<string>("");
  const [uploadedFiles, setUploadedFiles] = useState<UploadedSourceFile[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // SVG Generator Prompt State
  const [svgPromptInput, setSvgPromptInput] = useState<string>("");
  const [newSvgFilename, setNewSvgFilename] = useState<string>("Q006.svg");
  const [isGeneratingSvg, setIsGeneratingSvg] = useState<boolean>(false);
  const [svgGenError, setSvgGenError] = useState<string | null>(null);

  // Copy feedback
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [isZipping, setIsZipping] = useState<boolean>(false);

  const authFetch = useCallback(
    async (url: string, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers || {});
      if (authToken) {
        headers.set("Authorization", `Bearer ${authToken}`);
      }
      const res = await fetch(url, { ...init, headers });
      if (res.status === 401 && authToken) {
        setAuthToken(null);
        setCurrentUser(null);
      }
      return res;
    },
    [authToken]
  );

  // Check initial auth status (whether first-run Admin setup is needed)
  useEffect(() => {
    const checkStatus = async () => {
      try {
        const res = await fetch("/api/auth/status");
        if (res.ok) {
          const data = await res.json();
          setNeedsAdminSetup(Boolean(data.needsAdminSetup));
          setEnvAdminPasscodeConfigured(Boolean(data.envAdminPasscodeConfigured));
        }
      } catch {
        // silent
      } finally {
        setAuthReady(true);
      }
    };
    void checkStatus();
  }, []);

  const fetchAuthProfileAndAdmin = useCallback(
    async (overrideToken?: string, overrideRole?: "admin" | "contributor") => {
      const tok = overrideToken ?? authToken;
      if (!tok) return;
      const headers = { Authorization: `Bearer ${tok}` };
      try {
        const meRes = await fetch("/api/auth/me", { headers });
        if (meRes.ok) {
          const meData = await meRes.json();
          setCurrentUser(meData.user);
          const actList: TopicAssignment[] = meData.activeAssignments || [];
          setActiveAssignments(actList);
          setCompletedAssignments(meData.completedAssignments || []);
          setIssueRequests(meData.issueRequests || []);
          if (meData.portalSettings) {
            setPortalSettings(meData.portalSettings);
          }
          if (meData.adminSetRules) {
            setNextGlobalStartId(meData.adminSetRules.nextGlobalStartId);
            if (meData.user?.role === "contributor") {
              setStartId((prev) =>
                prev === "Q001" ? meData.adminSetRules.nextGlobalStartId : prev
              );
            }
          }
          if (meData.user?.role === "contributor") {
            if (actList.length > 0) {
              setSelectedAssignmentId((prevId) => {
                const stillValid = actList.find((a) => a.id === prevId);
                const chosen = stillValid || actList[0];
                setTopic(chosen.topic);
                setDifficultyMode(chosen.difficultyMode);
                setLanguageMode(chosen.languageMode);
                setTargetSetSize(chosen.targetSetSize);
                setLockSetSize(true);
                return chosen.id;
              });
            } else {
              setSelectedAssignmentId("");
            }
          }
        }

        const role = overrideRole ?? currentUser?.role;
        if (role === "admin") {
          const admRes = await fetch("/api/admin/overview", { headers });
          if (admRes.ok) {
            const admData = await admRes.json();
            setAdminUsers(admData.users || []);
            setAdminAssignments(admData.assignments || []);
            setIssueRequests(admData.issueRequests || []);
            setAdminActivityLogs(admData.activityLogs || []);
            if (admData.portalSettings) {
              setPortalSettings({
                botUsername: admData.portalSettings.botUsername || "",
                adminTelegramConfigured: Boolean(
                  admData.portalSettings.adminTelegramChatId
                ),
                adminTelegramChatId:
                  admData.portalSettings.adminTelegramChatId || "",
              });
            }
          }
        }
      } catch {
        // silent
      }
    },
    [authToken, currentUser?.role]
  );

  const fetchProviderAndInbox = useCallback(async () => {
    if (!authToken || !currentUser) return;
    try {
      const requests: Promise<Response>[] = [
        authFetch("/api/providers"),
        authFetch("/api/telegram/inbox"),
        authFetch("/api/admin-rules"),
      ];
      if (currentUser.role === "admin") {
        requests.push(authFetch("/api/telegram/team-access"));
      }
      const [provRes, inboxRes, rulesRes, teamRes] = await Promise.all(requests);
      if (provRes?.ok) {
        const provData = (await provRes.json()) as ProviderStatus;
        setProviderStatus(provData);
      }
      if (inboxRes?.ok) {
        const inboxData = (await inboxRes.json()) as {
          items: TelegramInboxMeta[];
        };
        setTelegramItems(inboxData.items || []);
        if (inboxData.items?.length && !lastTelegramChatId) {
          setLastTelegramChatId(inboxData.items[0].chatId);
        }
      }
      if (teamRes?.ok) {
        const teamData = (await teamRes.json()) as {
          restrictEnabled: boolean;
          members: TeamMemberEntry[];
          envString: string;
        };
        setTeamRestrictEnabled(Boolean(teamData.restrictEnabled));
        setTeamMembers(teamData.members || []);
        setTeamEnvString(teamData.envString || "");
      }
      if (rulesRes?.ok) {
        const rulesData = (await rulesRes.json()) as {
          adminSetRules: AdminSetRulesState;
          accumulators: TelegramAccumulatorSummary[];
          archives: GeneratedArchiveSummary[];
        };
        if (rulesData.adminSetRules) {
          if (currentUser.role === "admin") {
            setTargetSetSize(rulesData.adminSetRules.targetSetSize);
            setCustomSetSizeInput(String(rulesData.adminSetRules.targetSetSize));
            setLockSetSize(rulesData.adminSetRules.lockSetSize);
          }
          setNextGlobalStartId(rulesData.adminSetRules.nextGlobalStartId);
        }
        setTelegramAccumulators(rulesData.accumulators || []);
        setGeneratedArchives(rulesData.archives || []);
      }
    } catch {
      // silent fetch fallback
    }
  }, [authToken, currentUser, authFetch, lastTelegramChatId]);

  const handleAuthenticated = (token: string, user: SafePortalUser) => {
    setAuthToken(token);
    setCurrentUser(user);
    setNeedsAdminSetup(false);
    setShareFeedback(null);
    setAccumulationNotice(null);
    if (user.role === "contributor") {
      // Contributors start with a clean empty grid locked strictly to their assigned chapters
      setQuestions([]);
      setSvgs({});
      setSelectedQid("");
      setSelectedSvgKey("");
      setSelectedPresetId("blank-workspace");
      setActiveTab("grid");
    } else {
      setActiveTab("team-admin");
    }
    void fetchAuthProfileAndAdmin(token, user.role);
  };

  const handleLogout = async () => {
    try {
      await authFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    setAuthToken(null);
    setCurrentUser(null);
    setActiveAssignments([]);
    setCompletedAssignments([]);
    setIssueRequests([]);
    setAdminActivityLogs([]);
    setGeneratedArchives([]);
    setTelegramItems([]);
  };

  const handleSelectContributorAssignment = (assignment: TopicAssignment) => {
    setSelectedAssignmentId(assignment.id);
    setTopic(assignment.topic);
    setDifficultyMode(assignment.difficultyMode);
    setLanguageMode(assignment.languageMode);
    setTargetSetSize(assignment.targetSetSize);
    setLockSetSize(true);
    setStartId(nextGlobalStartId);
    setQuestions([]);
    setSvgs({});
    setSelectedQid("");
    setStudioAccumulating(false);
    setAccumulationNotice(null);
  };

  useEffect(() => {
    if (!authToken || !currentUser) return;
    void fetchProviderAndInbox();
    void fetchAuthProfileAndAdmin();
    const interval = setInterval(() => {
      void fetchProviderAndInbox();
      void fetchAuthProfileAndAdmin();
    }, 6000);
    return () => clearInterval(interval);
  }, [authToken, currentUser?.id, fetchProviderAndInbox, fetchAuthProfileAndAdmin]);

  const handleUpdateAdminRules = async (updates: {
    targetSetSize?: number;
    lockSetSize?: boolean;
    nextGlobalStartId?: string;
    action?: "flush-accumulator" | "clear-accumulator";
    chatId?: string;
  }) => {
    if (!isAdmin) return;
    try {
      const res = await authFetch("/api/admin-rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      const data = await res.json();
      if (res.ok && data.adminSetRules) {
        setTargetSetSize(data.adminSetRules.targetSetSize);
        setCustomSetSizeInput(String(data.adminSetRules.targetSetSize));
        setLockSetSize(data.adminSetRules.lockSetSize);
        setNextGlobalStartId(data.adminSetRules.nextGlobalStartId);
        setTelegramAccumulators(data.accumulators || []);
        setGeneratedArchives(data.archives || []);
      }
    } catch {
      // ignore
    }
  };

  const triggerCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => {
      setCopiedId((prev) => (prev === id ? null : prev));
    }, 2000);
  };

  // Apply dynamic Start Question_ID re-sequencing across rows + SVG bundle
  const handleApplyStartId = (newStartId: string) => {
    const cleaned = newStartId.trim().toUpperCase() || "Q001";
    setStartId(cleaned);
    void handleUpdateAdminRules({ nextGlobalStartId: cleaned });
    if (questions.length === 0) return;
    const reseq = resequenceDataset(questions, svgs, cleaned);
    setQuestions(reseq.questions);
    setSvgs(reseq.svgs);
    if (reseq.questions.length > 0) {
      setSelectedQid(reseq.questions[0].Question_ID);
    }
    const firstSvgKey = Object.keys(reseq.svgs)[0];
    if (firstSvgKey) {
      setSelectedSvgKey(firstSvgKey);
    }
  };

  // Load a reference batch or clear workspace for a fresh PDF/image upload
  const handleSelectPreset = (presetId: string) => {
    setStudioAccumulating(false);
    setAccumulationNotice(null);
    if (presetId === "blank-workspace") {
      setSelectedPresetId("blank-workspace");
      setQuestions([]);
      setSvgs({});
      setSelectedQid("");
      setSelectedSvgKey("");
      return;
    }
    const found = PRESET_BATCHES.find((b) => b.id === presetId);
    if (!found) return;
    setSelectedPresetId(found.id);
    setTopic(found.topic);
    setDifficultyMode(found.difficultyMode);
    const reseq = resequenceDataset(found.questions, found.svgs, startId);
    setQuestions(reseq.questions);
    setSvgs(reseq.svgs);
    if (reseq.questions.length > 0) {
      setSelectedQid(reseq.questions[0].Question_ID);
    }
    const firstSvg = Object.keys(reseq.svgs)[0];
    if (firstSvg) {
      setSelectedSvgKey(firstSvg);
    }
  };

  const handleTopicChange = (newTopic: ApprovedTopic) => {
    setTopic(newTopic);
    setQuestions((prev) =>
      prev.map((q) => ({
        ...q,
        Topic: newTopic,
      }))
    );
  };

  const handleDifficultyModeChange = (newMode: DifficultyMode) => {
    setDifficultyMode(newMode);
    if (newMode === "Easy" || newMode === "Medium" || newMode === "Hard") {
      setQuestions((prev) =>
        prev.map((q) => ({
          ...q,
          Difficulty: newMode,
        }))
      );
    } else if (newMode === "Mixed 20/60/20") {
      setQuestions((prev) => {
        const uniqueQids: string[] = [];
        for (const q of prev) {
          if (!uniqueQids.includes(q.Question_ID)) {
            uniqueQids.push(q.Question_ID);
          }
        }
        const total = uniqueQids.length || 1;
        const easyCount = Math.max(1, Math.round(total * 0.2));
        const hardCount = Math.max(1, Math.round(total * 0.2));
        const qidToDiff = new Map<string, DifficultyLevel>();
        uniqueQids.forEach((qid, idx) => {
          if (idx < easyCount) qidToDiff.set(qid, "Easy");
          else if (idx >= total - hardCount) qidToDiff.set(qid, "Hard");
          else qidToDiff.set(qid, "Medium");
        });
        return prev.map((q) => ({
          ...q,
          Difficulty: qidToDiff.get(q.Question_ID) || "Medium",
        }));
      });
    }
  };

  const {
    startId: actualStartId,
    endId: actualEndId,
    uniqueCount,
  } = useMemo(
    () => getStartAndEndIds(questions, startId),
    [questions, startId]
  );

  const enforceFixedCount = isContributor || lockSetSize;
  const remainingQuestionsNeeded = Math.max(0, targetSetSize - uniqueCount);
  const isBlockedByFixedCount =
    enforceFixedCount && uniqueCount < targetSetSize;

  const dynamicBaseName = useMemo(
    () =>
      buildBundleBaseName(topic, difficultyMode, actualStartId, actualEndId),
    [topic, difficultyMode, actualStartId, actualEndId]
  );

  const dynamicXlsxFilename = useMemo(
    () =>
      buildWorkbookFilename(
        topic,
        difficultyMode,
        actualStartId,
        actualEndId
      ),
    [topic, difficultyMode, actualStartId, actualEndId]
  );

  const dynamicZipFilename = useMemo(
    () => buildZipFilename(topic, difficultyMode, actualStartId, actualEndId),
    [topic, difficultyMode, actualStartId, actualEndId]
  );

  const validationIssues = useMemo(
    () =>
      validateDataset(
        questions,
        svgs,
        diagramFormat,
        startId,
        targetSetSize,
        lockSetSize && studioAccumulating
      ),
    [
      questions,
      svgs,
      diagramFormat,
      startId,
      targetSetSize,
      lockSetSize,
      studioAccumulating,
    ]
  );

  const errorCount = validationIssues.filter(
    (i) => i.severity === "error"
  ).length;

  const filteredQuestions = useMemo(() => {
    return questions.filter((q) => {
      if (difficultyFilter !== "ALL" && q.Difficulty !== difficultyFilter) {
        return false;
      }
      if (!searchQuery.trim()) return true;
      const query = searchQuery.toLowerCase();
      return (
        q.Question_ID.toLowerCase().includes(query) ||
        q.Question.toLowerCase().includes(query) ||
        q.Explanation.toLowerCase().includes(query) ||
        (q.sourceRef && q.sourceRef.toLowerCase().includes(query))
      );
    });
  }, [questions, difficultyFilter, searchQuery]);

  const logClientActivity = useCallback(
    (payload: {
      action: ActivityLogAction;
      summary: string;
      chapter?: string;
      details?: string;
    }) => {
      if (!authToken) return;
      void authFetch("/api/activity/log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }).catch(() => {
        // non-blocking audit log
      });
    },
    [authToken, authFetch]
  );

  const appendFilesToQueue = useCallback(
    async (rawFiles: File[], source: "upload" | "paste" | "drop") => {
      const supportedFiles = rawFiles.filter((file) => {
        const type = (file.type || "").toLowerCase();
        const nameLower = (file.name || "").toLowerCase();
        return (
          type.startsWith("image/") ||
          type === "application/pdf" ||
          nameLower.endsWith(".pdf") ||
          /\.(png|jpe?g|webp|gif)$/i.test(nameLower)
        );
      });

      if (supportedFiles.length === 0) {
        setExtractError(
          "Only image files (PNG, JPG, WebP, GIF) and PDFs are supported."
        );
        return;
      }

      const timestamp = new Date()
        .toTimeString()
        .slice(0, 8)
        .replace(/:/g, "");

      const readPromises = supportedFiles.map(
        (file, idx) =>
          new Promise<UploadedSourceFile>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const result = String(reader.result || "");
              const base64Clean = result.includes(",")
                ? result.split(",")[1]
                : result;
              const resolvedMime =
                file.type ||
                (file.name.toLowerCase().endsWith(".pdf")
                  ? "application/pdf"
                  : "image/png");
              const ext =
                resolvedMime === "application/pdf"
                  ? "pdf"
                  : resolvedMime.split("/")[1]?.replace("jpeg", "jpg") || "png";
              const fallbackName =
                source === "paste"
                  ? `pasted_image_${timestamp}_${idx + 1}.${ext}`
                  : `uploaded_${timestamp}_${idx + 1}.${ext}`;
              const cleanName =
                file.name && file.name !== "image.png" && file.name !== "blob"
                  ? file.name
                  : fallbackName;

              resolve({
                name: cleanName,
                mimeType: resolvedMime,
                base64: base64Clean,
              });
            };
            reader.onerror = reject;
            reader.readAsDataURL(file);
          })
      );

      const loaded = await Promise.all(readPromises);
      setExtractError(null);
      setUploadedFiles((prev) => [...prev, ...loaded]);

      const noticeMsg =
        source === "paste"
          ? `Pasted ${loaded.length} image${loaded.length > 1 ? "s" : ""} directly from clipboard (${loaded
              .map((f) => f.name)
              .join(", ")}) — ready to extract!`
          : source === "drop"
          ? `Added ${loaded.length} dropped file${loaded.length > 1 ? "s" : ""} to queue.`
          : `Queued ${loaded.length} file${loaded.length > 1 ? "s" : ""} for extraction.`;
      setPasteNotice(noticeMsg);
      setTimeout(() => {
        setPasteNotice((prev) => (prev === noticeMsg ? null : prev));
      }, 4500);

      logClientActivity({
        action: source === "paste" ? "file_pasted" : "file_uploaded",
        chapter: topic,
        summary:
          source === "paste"
            ? `Pasted ${loaded.length} image(s) from clipboard`
            : `Queued ${loaded.length} file(s) via ${source}`,
        details: loaded
          .map((f) => f.name)
          .slice(0, 5)
          .join(", "),
      });
    },
    [logClientActivity, topic]
  );

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    await appendFilesToQueue(Array.from(fileList), "upload");
    e.target.value = "";
  };

  const handleClipboardPasteEvent = useCallback(
    (items: DataTransferItemList | null | undefined): boolean => {
      if (!items || items.length === 0) return false;
      if (isContributor && activeAssignments.length === 0) return false;
      const imageOrPdfFiles: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (
          item.kind === "file" &&
          (item.type.startsWith("image/") || item.type === "application/pdf")
        ) {
          const f = item.getAsFile();
          if (f) imageOrPdfFiles.push(f);
        }
      }
      if (imageOrPdfFiles.length === 0) return false;
      void appendFilesToQueue(imageOrPdfFiles, "paste");
      return true;
    },
    [appendFilesToQueue, isContributor, activeAssignments.length]
  );

  const handlePasteFromClipboardButton = async () => {
    if (isContributor && activeAssignments.length === 0) return;
    setExtractError(null);
    if (!navigator.clipboard || typeof navigator.clipboard.read !== "function") {
      setPasteNotice(
        "Tip: Press Ctrl+V (or Cmd+V on Mac) anywhere on this page to paste a copied screenshot directly!"
      );
      return;
    }
    try {
      const clipboardItems = await navigator.clipboard.read();
      const extractedFiles: File[] = [];
      for (const item of clipboardItems) {
        const imgType = item.types.find((t) => t.startsWith("image/"));
        if (imgType) {
          const blob = await item.getType(imgType);
          const ext = imgType.split("/")[1]?.replace("jpeg", "jpg") || "png";
          extractedFiles.push(
            new File([blob], `pasted_screenshot.${ext}`, { type: imgType })
          );
        }
      }
      if (extractedFiles.length === 0) {
        setExtractError(
          "No image found in clipboard. Copy an image or take a screenshot first, then click Paste Image or press Ctrl+V."
        );
        return;
      }
      await appendFilesToQueue(extractedFiles, "paste");
    } catch {
      setPasteNotice(
        "Browser blocked direct clipboard button — simply press Ctrl+V (or Cmd+V) anywhere here to paste your image immediately."
      );
    }
  };

  useEffect(() => {
    if (!currentUser || activeTab !== "grid") return;
    const onWindowPaste = (e: ClipboardEvent) => {
      if (handleClipboardPasteEvent(e.clipboardData?.items)) {
        e.preventDefault();
      }
    };
    window.addEventListener("paste", onWindowPaste);
    return () => window.removeEventListener("paste", onWindowPaste);
  }, [currentUser, activeTab, handleClipboardPasteEvent]);

  const handleRemoveUploadedFile = (index: number) => {
    const target = uploadedFiles[index];
    setUploadedFiles((prev) => prev.filter((_, i) => i !== index));
    if (target) {
      logClientActivity({
        action: "file_removed",
        chapter: topic,
        summary: `Removed queued file "${target.name}"`,
      });
    }
  };

  const handleClearUploadedFiles = () => {
    if (uploadedFiles.length === 0) return;
    const count = uploadedFiles.length;
    setUploadedFiles([]);
    logClientActivity({
      action: "file_removed",
      chapter: topic,
      summary: `Cleared ${count} queued file(s) from upload queue`,
    });
  };

  const handleSaveToArchiveAndAdvance = async (
    qList: QuestionRow[],
    svgMap: Record<string, string>,
    setTopicName: ApprovedTopic,
    setDiffMode: DifficultyMode,
    alsoDownloadFiles = true
  ) => {
    if (qList.length === 0) return;
    setIsSavingArchive(true);
    setExtractError(null);
    try {
      const res = await authFetch("/api/archives/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          questions: qList,
          svgs: svgMap,
          topic: setTopicName,
          difficultyMode: setDiffMode,
          assignmentId: isContributor ? selectedAssignmentId || undefined : undefined,
          shareWithAdmin: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Could not archive and share question set.");
      }

      // Download the server-finalized files so Question_IDs are 100% globally unique and matching!
      if (alsoDownloadFiles) {
        if (data.archive?.xlsxBase64 && data.archive?.zipBase64) {
          triggerBase64Download(
            data.archive.xlsxBase64,
            data.archive.xlsxFilename,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          );
          triggerBase64Download(
            data.archive.zipBase64,
            data.archive.zipFilename,
            "application/zip"
          );
        } else {
          const { startId: sId, endId: eId } = getStartAndEndIds(qList, startId);
          const matchingZipName = buildZipFilename(
            setTopicName,
            setDiffMode,
            sId,
            eId
          );
          downloadExcelWorkbook(
            qList,
            setTopicName,
            setDiffMode,
            diagramFormat,
            sId
          );
          setIsZipping(true);
          try {
            await downloadImagesZip(svgMap, diagramFormat, matchingZipName);
          } finally {
            setIsZipping(false);
          }
        }
      }

      if (data.nextStartId) {
        setNextGlobalStartId(data.nextStartId);
        setStartId(data.nextStartId);
      }

      if (data.completedAssignment) {
        setQuestions([]);
        setSvgs({});
        setSelectedQid("");
        setStudioAccumulating(false);
        setAccumulationNotice(
          `Chapter "${data.completedAssignment.topic}" is DONE (${data.archive.uniqueQuestionCount} Qs), automatically removed from your active chapters, downloaded (${data.archive.xlsxFilename} + ${data.archive.zipFilename}), and saved in the shared portal archive!`
        );
      }

      await Promise.all([fetchProviderAndInbox(), fetchAuthProfileAndAdmin()]);
      return {
        ok: true,
        completedAssignment: data.completedAssignment as
          | { topic: string }
          | undefined,
        archive: data.archive as
          | { xlsxFilename: string; zipFilename: string }
          | undefined,
        nextStartId: data.nextStartId as string | undefined,
      };
    } catch (err: unknown) {
      setExtractError(
        err instanceof Error ? err.message : "Failed to save & share set."
      );
      return { ok: false };
    } finally {
      setIsSavingArchive(false);
    }
  };

  const handleShareArchiveWithAdmin = async (archiveId: string) => {
    setShareFeedback(null);
    try {
      const res = await authFetch(
        `/api/archives/${encodeURIComponent(archiveId)}/share`,
        { method: "POST" }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not share with Admin.");
      setShareFeedback(
        "Shared with Admin in Web Portal! Both .xlsx and .zip are ready to download."
      );
      await fetchProviderAndInbox();
    } catch (err: unknown) {
      setExtractError(
        err instanceof Error ? err.message : "Could not share set with Admin."
      );
    }
  };

  const handleDownloadArchivedFile = async (
    archiveId: string,
    mode: "xlsx" | "zip" | "both" | "load"
  ) => {
    try {
      const res = await authFetch(
        `/api/archives/${encodeURIComponent(archiveId)}?mode=${encodeURIComponent(
          mode
        )}`
      );
      const data = await res.json();
      if (!res.ok || !data.archive) return;
      const arch = data.archive as GeneratedArchiveSummary & {
        questions: QuestionRow[];
        svgs: Record<string, string>;
        xlsxBase64: string;
        zipBase64: string;
      };

      if (mode === "load") {
        setTopic(arch.topic);
        setDifficultyMode(arch.difficultyMode);
        setStartId(arch.startId);
        setQuestions(arch.questions);
        setSvgs(arch.svgs || {});
        setSelectedQid(arch.questions[0]?.Question_ID || arch.startId);
        const firstSvg = Object.keys(arch.svgs || {})[0];
        if (firstSvg) setSelectedSvgKey(firstSvg);
        setSelectedPresetId("custom");
        setStudioAccumulating(false);
        setAccumulationNotice(null);
        setActiveTab("grid");
        return;
      }

      if (mode === "xlsx" || mode === "both") {
        triggerBase64Download(
          arch.xlsxBase64,
          arch.xlsxFilename,
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        );
      }
      if (mode === "zip" || mode === "both") {
        triggerBase64Download(
          arch.zipBase64,
          arch.zipFilename,
          "application/zip"
        );
      }
    } catch {
      // ignore
    }
  };

  const handleDeleteArchive = async (archiveId: string) => {
    try {
      const res = await authFetch(`/api/archives/${encodeURIComponent(archiveId)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setExtractError(data.error || "Could not delete archived set.");
        return;
      }
      await Promise.all([fetchProviderAndInbox(), fetchAuthProfileAndAdmin()]);
    } catch {
      // ignore
    }
  };

  const runExtraction = async (override?: {
    files?: UploadedSourceFile[];
    rawText?: string;
    topic?: ApprovedTopic;
    difficultyMode?: DifficultyMode;
    startId?: string;
    appendMode?: boolean;
  }) => {
    const targetFiles = override?.files ?? uploadedFiles;
    const targetText = override?.rawText ?? rawPasteInput;
    const targetTopic = override?.topic ?? topic;
    const targetDiff = override?.difficultyMode ?? difficultyMode;

    // Determine whether we are appending to an active partial set (when fixed question count lock is active)
    const isAppendingToPartial =
      override?.appendMode ??
      (enforceFixedCount &&
        studioAccumulating &&
        uniqueCount > 0 &&
        uniqueCount < targetSetSize);

    const effectiveStartId = isAppendingToPartial
      ? getNextSequentialId(actualEndId)
      : override?.startId ?? startId;

    if (isContributor && activeAssignments.length === 0) {
      setExtractError(
        "No active chapters in your queue. Use \"Create / Assign Chapter\" above to start a chapter first."
      );
      return;
    }

    if (targetFiles.length === 0 && !targetText.trim()) {
      setExtractError(
        "Upload any PDF/image file(s) or paste raw MCQ text first to run extraction."
      );
      return;
    }
    setIsExtracting(true);
    setExtractError(null);

    try {
      const res = await authFetch("/api/extract-questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          files: targetFiles.length > 0 ? targetFiles : undefined,
          rawText: targetText || undefined,
          topic: targetTopic,
          autoDetectTopic: false,
          difficultyMode: targetDiff,
          languageMode,
          startId: isAppendingToPartial ? effectiveStartId : nextGlobalStartId,
          provider: aiProvider,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Extraction failed");
      }

      // Strictly lock to the chosen chapter — never drift to another chapter
      const resolvedTopic: ApprovedTopic = targetTopic;
      setTopic(resolvedTopic);

      if (data.usedProvider) {
        setLastUsedProvider(
          data.usedProvider === "openai" ? "OpenAI (GPT-4o)" : "Gemini"
        );
      }

      const extractedRows: QuestionRow[] = (data.questions || []).map(
        (item: Partial<QuestionRow>, index: number) => {
          const fallbackId = `Q${String(index + 1).padStart(3, "0")}`;
          const diff =
            item.Difficulty === "Easy" ||
            item.Difficulty === "Medium" ||
            item.Difficulty === "Hard"
              ? item.Difficulty
              : "Medium";
          const ans =
            item.Correct_Ans === "A" ||
            item.Correct_Ans === "B" ||
            item.Correct_Ans === "C" ||
            item.Correct_Ans === "D"
              ? item.Correct_Ans
              : "A";
          const lang = item.Language === "hi" ? "hi" : "en";

          return {
            Question_ID: item.Question_ID || fallbackId,
            Course: "JEE Main",
            Subject: "Physics",
            Sub_Subject: "",
            Topic: resolvedTopic,
            Difficulty: diff,
            Language: lang,
            Question: item.Question || "",
            Option_A: (item.Option_A || "").slice(0, 190),
            Option_B: (item.Option_B || "").slice(0, 190),
            Option_C: (item.Option_C || "").slice(0, 190),
            Option_D: (item.Option_D || "").slice(0, 190),
            Correct_Ans: ans,
            Explanation: item.Explanation || "",
            Image_File: item.Image_File || "",
            OptA_Image_File: item.OptA_Image_File || "",
            OptB_Image_File: item.OptB_Image_File || "",
            OptC_Image_File: item.OptC_Image_File || "",
            OptD_Image_File: item.OptD_Image_File || "",
            Explanation_Image_File: item.Explanation_Image_File || "",
            Also_Link_Courses: "",
            sourceRef:
              item.sourceRef || `SRC-${String(index + 1).padStart(2, "0")}`,
            formulaNote: item.formulaNote || "",
          };
        }
      );

      const newSvgMap: Record<string, string> = {};
      for (const s of data.svgs || []) {
        if (s.filename && s.svgXml) {
          newSvgMap[s.filename] = s.svgXml;
        }
      }

      if (extractedRows.length > 0) {
        const reseqNew = resequenceDataset(
          extractedRows,
          newSvgMap,
          effectiveStartId
        );

        const combinedQuestions = isAppendingToPartial
          ? [...questions, ...reseqNew.questions]
          : reseqNew.questions;
        const combinedSvgs = isAppendingToPartial
          ? { ...svgs, ...reseqNew.svgs }
          : reseqNew.svgs;

        const {
          startId: combStart,
          endId: combEnd,
          uniqueCount: combCount,
        } = getStartAndEndIds(
          combinedQuestions,
          isAppendingToPartial ? actualStartId : effectiveStartId
        );

        setQuestions(combinedQuestions);
        setSvgs(combinedSvgs);
        setSelectedQid(reseqNew.questions[0].Question_ID);
        const firstNewSvg = Object.keys(reseqNew.svgs)[0];
        if (firstNewSvg) setSelectedSvgKey(firstNewSvg);
        setSelectedPresetId("custom");
        setUploadedFiles([]);
        setRawPasteInput("");

        // STRICT Fixed Assigned Question Count Rule: NEVER generate files if below targetSetSize!
        if (enforceFixedCount && combCount < targetSetSize) {
          const remaining = targetSetSize - combCount;
          const nextExpected = getNextSequentialId(combEnd);
          const { prefix, num, pad } = parseQuestionId(combStart);
          const targetFinalId = formatQuestionId(
            prefix,
            num + targetSetSize - 1,
            pad
          );
          const addedCount = getStartAndEndIds(
            reseqNew.questions,
            effectiveStartId
          ).uniqueCount;
          setStudioAccumulating(true);
          setAccumulationNotice(
            `Collected ${addedCount} question(s) for "${resolvedTopic}" (${reseqNew.questions[0].Question_ID}–${reseqNew.endId}). Total: ${combCount} / ${targetSetSize}. File generation is LOCKED until all ${targetSetSize} assigned questions are uploaded — please upload ${remaining} more question(s) (continuing from ${nextExpected} to ${targetFinalId}).`
          );
        } else if (enforceFixedCount && combCount >= targetSetSize) {
          // Exact fixed targetSetSize reached: slice strictly to targetSetSize, generate matching .xlsx & .zip, and advance sequence!
          const uniqueIds: string[] = [];
          for (const q of combinedQuestions) {
            if (!uniqueIds.includes(q.Question_ID)) {
              uniqueIds.push(q.Question_ID);
            }
          }
          const lockedSetIds = new Set(uniqueIds.slice(0, targetSetSize));
          const lockedQuestions = combinedQuestions
            .filter((q) => lockedSetIds.has(q.Question_ID))
            .map((q) => ({ ...q, Topic: resolvedTopic }));
          const lockedSvgs: Record<string, string> = {};
          for (const [k, xml] of Object.entries(combinedSvgs)) {
            if (
              Array.from(lockedSetIds).some((qid) =>
                k.toUpperCase().startsWith(qid.toUpperCase())
              )
            ) {
              lockedSvgs[k] = xml;
            }
          }

          setQuestions(lockedQuestions);
          setSvgs(lockedSvgs);
          setStudioAccumulating(false);

          const lockedEndId = uniqueIds[targetSetSize - 1] || combEnd;
          const nextSetStart = getNextSequentialId(lockedEndId);

          const saveResult = await handleSaveToArchiveAndAdvance(
            lockedQuestions,
            lockedSvgs,
            resolvedTopic,
            targetDiff,
            true
          );

          if (saveResult?.ok && !saveResult.completedAssignment) {
            setAccumulationNotice(
              `Completed & archived fixed ${targetSetSize}-question set for "${resolvedTopic}" (${combStart}–${lockedEndId}) as matching .xlsx and .zip! Next set sequence is now ready at ${
                saveResult.nextStartId || nextSetStart
              }.`
            );
          }
        } else {
          setStudioAccumulating(false);
          setAccumulationNotice(null);
        }
      }
    } catch (err: unknown) {
      setExtractError(
        err instanceof Error ? err.message : "Failed to extract questions"
      );
    } finally {
      setIsExtracting(false);
    }
  };

  // Telegram Bot Actions
  const handleSyncTelegram = async () => {
    setIsSyncingTelegram(true);
    setTelegramError(null);
    setTelegramNotice(null);
    try {
      const res = await authFetch("/api/telegram/sync", { method: "POST" });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Telegram sync failed");
      }
      setTelegramNotice(
        data.importedCount > 0
          ? `Imported ${data.importedCount} new upload(s) from Telegram.`
          : "Inbox is up to date. Send a photo or PDF to your Telegram bot and click Sync."
      );
      await fetchProviderAndInbox();
    } catch (err: unknown) {
      setTelegramError(
        err instanceof Error ? err.message : "Could not sync Telegram messages"
      );
    } finally {
      setIsSyncingTelegram(false);
    }
  };

  const handleRegisterTelegramWebhook = async () => {
    if (!isAdmin) return;
    setIsRegisteringWebhook(true);
    setTelegramError(null);
    setTelegramNotice(null);
    try {
      const res = await authFetch("/api/telegram/setup-webhook", {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Webhook registration failed");
      }
      setTelegramNotice(
        `Live webhook active at ${data.webhookUrl}. Files sent to your bot will arrive automatically.`
      );
      await fetchProviderAndInbox();
    } catch (err: unknown) {
      setTelegramError(
        err instanceof Error ? err.message : "Could not register webhook"
      );
    } finally {
      setIsRegisteringWebhook(false);
    }
  };

  const handleLoadTelegramItem = async (
    item: TelegramInboxMeta,
    autoRunExtract: boolean
  ) => {
    setTelegramError(null);
    try {
      const res = await authFetch(
        `/api/telegram/inbox/${encodeURIComponent(item.id)}`
      );
      const data = await res.json();
      if (!res.ok || !data.item) {
        throw new Error(data.error || "Failed to load Telegram file");
      }

      const full = data.item as TelegramInboxMeta & {
        base64?: string;
        extractedBundle?: {
          topic: ApprovedTopic;
          difficultyMode: DifficultyMode;
          startId: string;
          endId: string;
          xlsxFilename: string;
          questions: QuestionRow[];
          svgs: Record<string, string>;
          usedProvider: string;
        };
      };
      setLastTelegramChatId(full.chatId);

      // If the background Telegram auto-reply bot already extracted this file, load it immediately!
      if (full.extractedBundle && full.extractedBundle.questions.length > 0) {
        const b = full.extractedBundle;
        setTopic(b.topic);
        setDifficultyMode(b.difficultyMode);
        setStartId(b.startId);
        setQuestions(b.questions);
        setSvgs(b.svgs || {});
        setSelectedQid(b.questions[0]?.Question_ID || b.startId);
        const firstSvg = Object.keys(b.svgs || {})[0];
        if (firstSvg) setSelectedSvgKey(firstSvg);
        setSelectedPresetId("custom");
        setLastUsedProvider(
          b.usedProvider === "openai" ? "OpenAI (GPT-4o)" : "Gemini"
        );
        setActiveTab("grid");
        return;
      }

      const hints = parseCaptionHints(full.caption);
      const nextTopic = hints.topic ?? topic;
      const nextDiff = hints.difficultyMode ?? difficultyMode;
      const nextStartId = hints.startId ?? startId;

      if (hints.topic) setTopic(hints.topic);
      if (hints.difficultyMode) setDifficultyMode(hints.difficultyMode);
      if (hints.startId) setStartId(hints.startId);

      const nextFiles: UploadedSourceFile[] = full.base64
        ? [
            {
              name: full.fileName,
              mimeType: full.mimeType,
              base64: full.base64,
            },
          ]
        : [];
      const nextText = !full.base64 ? full.textContent : "";

      setUploadedFiles(nextFiles);
      setRawPasteInput(nextText);
      setActiveTab("grid");

      if (autoRunExtract) {
        await runExtraction({
          files: nextFiles,
          rawText: nextText,
          topic: nextTopic,
          difficultyMode: nextDiff,
          startId: nextStartId,
        });
      }
    } catch (err: unknown) {
      setTelegramError(
        err instanceof Error ? err.message : "Failed to load Telegram file"
      );
    }
  };

  const handleDeleteTelegramItem = async (id: string) => {
    if (!isAdmin) return;
    try {
      await authFetch(`/api/telegram/inbox/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      await fetchProviderAndInbox();
    } catch {
      // ignore
    }
  };

  const handleSendBundleToTelegram = async () => {
    if (isAdmin && !lastTelegramChatId.trim()) {
      setTelegramError(
        "Enter or select a Telegram Chat ID (or sync a message from your bot first)."
      );
      return;
    }
    setIsSendingToTelegram(true);
    setTelegramError(null);
    setTelegramNotice(null);
    try {
      const { filename, base64: xlsxBase64 } = buildExcelWorkbookBase64(
        questions,
        topic,
        difficultyMode,
        diagramFormat,
        startId
      );
      const matchingZipName = filename.replace(/\.xlsx$/i, ".zip");
      const zipBase64 = await buildImagesZipBase64(svgs, diagramFormat);

      const res = await authFetch("/api/telegram/send-bundle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatId: lastTelegramChatId.trim(),
          xlsxFilename: filename,
          zipFilename: matchingZipName,
          xlsxBase64,
          zipBase64,
          summaryText: `JEE Main Physics (${topic} · ${difficultyMode} · ${actualStartId}-${actualEndId}): ${uniqueCount} verified MCQs + ${Object.keys(svgs).length} diagrams.`,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Failed to send bundle to Telegram");
      }
      setTelegramNotice(
        `Sent ${filename} and matching ${matchingZipName} directly to Telegram.`
      );
    } catch (err: unknown) {
      setTelegramError(
        err instanceof Error ? err.message : "Failed to send to Telegram"
      );
    } finally {
      setIsSendingToTelegram(false);
    }
  };

  const handleSetTeamAccessMode = async (restrictEnabled: boolean) => {
    if (!isAdmin) return;
    setTelegramError(null);
    try {
      const res = await authFetch("/api/telegram/team-access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set-mode", restrictEnabled }),
      });
      const data = await res.json();
      if (res.ok) {
        setTeamRestrictEnabled(Boolean(data.restrictEnabled));
        setTeamMembers(data.members || []);
        setTeamEnvString(data.envString || "");
      }
    } catch {
      // ignore
    }
  };

  const handleAddTeamMember = async () => {
    if (!isAdmin || !newMemberChatId.trim()) return;
    setTelegramError(null);
    try {
      const res = await authFetch("/api/telegram/team-access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "add",
          chatId: newMemberChatId.trim(),
          label: newMemberLabel.trim() || "Team Member",
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Could not add team member");
      }
      setTeamRestrictEnabled(Boolean(data.restrictEnabled));
      setTeamMembers(data.members || []);
      setTeamEnvString(data.envString || "");
      setNewMemberChatId("");
      setNewMemberLabel("");
      setTelegramNotice(
        `Authorized Telegram Chat ID ${newMemberChatId.trim()} for team uploads.`
      );
    } catch (err: unknown) {
      setTelegramError(
        err instanceof Error ? err.message : "Failed to add team member"
      );
    }
  };

  const handleRemoveTeamMember = async (chatId: string) => {
    if (!isAdmin) return;
    try {
      const res = await authFetch("/api/telegram/team-access", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remove", chatId }),
      });
      const data = await res.json();
      if (res.ok) {
        setTeamMembers(data.members || []);
        setTeamEnvString(data.envString || "");
      }
    } catch {
      // ignore
    }
  };

  const handleGenerateCustomSvg = async () => {
    if (!svgPromptInput.trim() || !newSvgFilename.trim()) return;
    setIsGeneratingSvg(true);
    setSvgGenError(null);
    try {
      const cleanName = newSvgFilename.trim().endsWith(".svg")
        ? newSvgFilename.trim()
        : `${newSvgFilename.trim().replace(/\.png$/i, "")}.svg`;
      const res = await authFetch("/api/generate-svg", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: cleanName,
          prompt: svgPromptInput,
          questionContext: `Topic: ${topic}`,
          provider: aiProvider,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "SVG generation failed");
      }
      if (data.svgXml) {
        setSvgs((prev) => ({
          ...prev,
          [cleanName]: data.svgXml,
        }));
        setSelectedSvgKey(cleanName);
        setSvgPromptInput("");
      }
    } catch (err: unknown) {
      setSvgGenError(
        err instanceof Error ? err.message : "Could not generate SVG"
      );
    } finally {
      setIsGeneratingSvg(false);
    }
  };

  const handleUpdateQuestionField = (
    qid: string,
    lang: "en" | "hi",
    field: keyof QuestionRow,
    value: string
  ) => {
    setQuestions((prev) =>
      prev.map((q) =>
        q.Question_ID === qid && q.Language === lang
          ? { ...q, [field]: value }
          : q
      )
    );
  };

  const handleAddBlankQuestion = () => {
    if (uniqueCount >= targetSetSize) return;
    const defaultDiff: DifficultyLevel =
      difficultyMode === "Hard"
        ? "Hard"
        : difficultyMode === "Medium"
        ? "Medium"
        : "Easy";

    const tempRow: QuestionRow = {
      Question_ID: `TEMP_${Date.now()}`,
      Course: "JEE Main",
      Subject: "Physics",
      Sub_Subject: "",
      Topic: topic,
      Difficulty: defaultDiff,
      Language: "en",
      Question: "Enter JEE Main Physics question stem...",
      Option_A: "Option A",
      Option_B: "Option B",
      Option_C: "Option C",
      Option_D: "Option D",
      Correct_Ans: "A",
      Explanation: "Step-by-step verified solution...",
      Image_File: "",
      OptA_Image_File: "",
      OptB_Image_File: "",
      OptC_Image_File: "",
      OptD_Image_File: "",
      Explanation_Image_File: "",
      Also_Link_Courses: "",
    };
    const reseq = resequenceDataset(
      [...questions, tempRow],
      svgs,
      startId
    );
    setQuestions(reseq.questions);
    setSelectedQid(
      reseq.questions[reseq.questions.length - 1]?.Question_ID || startId
    );
  };

  const handleDeleteQuestion = (qid: string) => {
    const targetRow = questions.find((q) => q.Question_ID === qid);
    const remaining = questions.filter((q) => q.Question_ID !== qid);
    const reseq = resequenceDataset(remaining, svgs, startId);
    setQuestions(reseq.questions);
    setSvgs(reseq.svgs);
    if (reseq.questions.length > 0) {
      setSelectedQid(reseq.questions[0].Question_ID);
    } else {
      setSelectedQid("");
    }
    logClientActivity({
      action: "question_deleted",
      chapter: targetRow?.Topic || topic,
      summary: `Deleted question ${qid} from workspace grid`,
      details: targetRow?.Question
        ? targetRow.Question.slice(0, 140)
        : undefined,
    });
  };

  const handleDownloadBoth = async () => {
    if (isBlockedByFixedCount) {
      setExtractError(
        `Cannot generate Excel & ZIP yet: only ${uniqueCount} of ${targetSetSize} assigned questions collected for "${topic}". Please upload ${remainingQuestionsNeeded} more question(s) first.`
      );
      return;
    }
    const result = await handleSaveToArchiveAndAdvance(
      questions,
      svgs,
      topic,
      difficultyMode,
      true
    );
    if (!result?.ok) return;
    setStudioAccumulating(false);
    if (!result.completedAssignment) {
      const xlsxName = result.archive?.xlsxFilename || dynamicXlsxFilename;
      const zipName = result.archive?.zipFilename || dynamicZipFilename;
      const nextId = result.nextStartId || getNextSequentialId(actualEndId);
      setAccumulationNotice(
        `Archived & downloaded matching pair: ${xlsxName} + ${zipName}. Continuous Question_ID sequence advanced to ${nextId}.`
      );
    }
  };

  const tsvWithHeader = useMemo(
    () => buildTsvString(questions, diagramFormat, true),
    [questions, diagramFormat]
  );

  const colabScript = useMemo(
    () =>
      buildColabPythonScript(
        questions,
        svgs,
        topic,
        difficultyMode,
        diagramFormat,
        startId,
        targetSetSize
      ),
    [
      questions,
      svgs,
      topic,
      difficultyMode,
      diagramFormat,
      startId,
      targetSetSize,
    ]
  );

  const masterPromptText = useMemo(
    () =>
      buildMasterPrompt({
        topic,
        difficultyMode,
        languageMode,
        startId,
        diagramFormat,
        targetSetSize,
      }),
    [
      topic,
      difficultyMode,
      languageMode,
      startId,
      diagramFormat,
      targetSetSize,
    ]
  );

  const activeQuestion =
    questions.find((q) => q.Question_ID === selectedQid) || questions[0];

  const auditRows = useMemo(() => {
    const seen = new Set<string>();
    const list: QuestionRow[] = [];
    for (const q of questions) {
      if (!seen.has(q.Question_ID)) {
        seen.add(q.Question_ID);
        list.push(q);
      }
    }
    return list;
  }, [questions]);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#f8f9fa] flex items-center justify-center text-xs text-slate-500">
        Loading JEE Main Physics Portal...
      </div>
    );
  }

  if (!currentUser || !authToken) {
    return (
      <AuthGate
        needsAdminSetup={needsAdminSetup}
        envAdminPasscodeConfigured={envAdminPasscodeConfigured}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const pendingIssueCount = issueRequests.filter(
    (r) => r.status === "pending"
  ).length;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar with Role-Based Navigation & User Session */}
      <header className="flex items-center justify-between gap-6 px-6 py-3.5 bg-white border-b border-slate-200 sticky top-0 z-30">
        <div className="flex items-center gap-3 shrink-0">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab(isAdmin ? "team-admin" : "grid");
            }}
            className="text-base font-bold tracking-tight text-slate-900 font-display whitespace-nowrap shrink-0"
          >
            JEE Physics Ingestion Portal
          </a>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono font-semibold rounded bg-slate-100 text-slate-700">
            <Shield className="w-3 h-3" />
            {isAdmin ? "Admin" : `Contributor · @${currentUser.username}`}
          </span>
        </div>

        <nav className="flex items-center gap-5 text-sm font-medium text-slate-600 overflow-x-auto">
          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                setActiveTab("team-admin");
                void fetchAuthProfileAndAdmin();
              }}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === "team-admin"
                  ? "border-slate-900 text-slate-900 font-semibold"
                  : "border-transparent hover:text-slate-900"
              }`}
            >
              Team &amp; Chapters
              {pendingIssueCount > 0 ? ` (${pendingIssueCount}!)` : ""}
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab("grid")}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === "grid"
                ? "border-slate-900 text-slate-900 font-semibold"
                : "border-transparent hover:text-slate-900"
            }`}
          >
            {isContributor ? "My Assigned Workspace" : "Ingestion & Grid"}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("svg-studio")}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === "svg-studio"
                ? "border-slate-900 text-slate-900 font-semibold"
                : "border-transparent hover:text-slate-900"
            }`}
          >
            SVG Studio
          </button>
          {isAdmin && (
            <>
              <button
                type="button"
                onClick={() => setActiveTab("export-colab")}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === "export-colab"
                    ? "border-slate-900 text-slate-900 font-semibold"
                    : "border-transparent hover:text-slate-900"
                }`}
              >
                Audit &amp; Colab
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("master-prompt")}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  activeTab === "master-prompt"
                    ? "border-slate-900 text-slate-900 font-semibold"
                    : "border-transparent hover:text-slate-900"
                }`}
              >
                Master Prompt
              </button>
            </>
          )}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          {activeTab !== "team-admin" && (
            <button
              type="button"
              onClick={handleDownloadBoth}
              disabled={
                isZipping ||
                isSavingArchive ||
                questions.length === 0 ||
                isBlockedByFixedCount
              }
              title={
                isBlockedByFixedCount
                  ? `Upload ${remainingQuestionsNeeded} more question(s) to reach the fixed ${targetSetSize}-question target before generating files`
                  : "Generate, archive, and download matching .xlsx and .zip"
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                {isZipping || isSavingArchive
                  ? "Packaging..."
                  : isBlockedByFixedCount
                  ? `Upload ${remainingQuestionsNeeded} More Qs (${uniqueCount}/${targetSetSize})`
                  : isContributor
                  ? "Finish Chapter & Download (.xlsx + .zip)"
                  : `Archive & Download (.xlsx + .zip)`}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            title="Sign out"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      {/* Main Workspace Container */}
      <div className="max-w-[1440px] w-full mx-auto px-6 py-6 flex-1 flex flex-col gap-6">
        {/* ADMIN TEAM, CHAPTER ASSIGNMENT, ISSUE REQUESTS & LIVE ACTIVITY LOG TAB */}
        {isAdmin && activeTab === "team-admin" && (
          <AdminTeamPanel
            users={adminUsers}
            assignments={adminAssignments}
            issueRequests={issueRequests}
            activityLogs={adminActivityLogs}
            defaultTargetSetSize={targetSetSize}
            authFetch={authFetch}
            onRefreshAdminData={async () => {
              await Promise.all([
                fetchAuthProfileAndAdmin(),
                fetchProviderAndInbox(),
              ]);
            }}
          />
        )}

        {/* CONTRIBUTOR ASSIGNED CHAPTERS, CREATE CHAPTER & CHAPTER ISSUE REQUESTS */}
        {isContributor && (
          <ContributorPanel
            user={currentUser}
            activeAssignments={activeAssignments}
            completedAssignments={completedAssignments}
            issueRequests={issueRequests}
            selectedAssignmentId={selectedAssignmentId}
            defaultTargetSetSize={targetSetSize}
            onSelectAssignment={handleSelectContributorAssignment}
            onAssignmentDeleted={(deletedId) => {
              if (deletedId === selectedAssignmentId) {
                setQuestions([]);
                setSvgs({});
                setSelectedQid("");
                setStudioAccumulating(false);
                setAccumulationNotice(null);
              }
            }}
            authFetch={authFetch}
            onRefreshMe={async () => {
              await Promise.all([
                fetchAuthProfileAndAdmin(),
                fetchProviderAndInbox(),
              ]);
            }}
          />
        )}

        {/* SECTION 1: TARGET SET CONFIGURATION & DYNAMIC ID SEQUENCING */}
        {activeTab !== "team-admin" && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-5">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
            <div>
              <h1 className="text-xl font-bold text-slate-900 font-display tracking-tight">
                {isContributor
                  ? `Assigned Chapter Workspace · ${
                      activeAssignments.length > 0 ? topic : "Awaiting Assignment"
                    }`
                  : "Universal JEE Main Physics PDF/Image → 21-Column Excel & Matching Diagram ZIP Pipeline"}
              </h1>
              {/* Zero-Pill Static Metadata with typographic separators */}
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1 tabular-nums">
                <span>
                  Matching Pair: {dynamicXlsxFilename} &amp;{" "}
                  {dynamicZipFilename}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Unique IDs: {actualStartId}–{actualEndId} ({uniqueCount} /{" "}
                  {targetSetSize} Target)
                </span>
                <span aria-hidden="true">·</span>
                <span>Next Global Sequence: {nextGlobalStartId}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {Object.keys(svgs).length} Diagrams (.{diagramFormat})
                </span>
                <span aria-hidden="true">·</span>
                {errorCount === 0 ? (
                  <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Schema Verified (0 Errors)
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-red-600 font-medium">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {errorCount} Schema Issue{errorCount > 1 ? "s" : ""} Found
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (isBlockedByFixedCount) return;
                  downloadExcelWorkbook(
                    questions,
                    topic,
                    difficultyMode,
                    diagramFormat,
                    startId
                  );
                }}
                disabled={questions.length === 0 || isBlockedByFixedCount}
                title={
                  isBlockedByFixedCount
                    ? `Locked until all ${targetSetSize} assigned questions are uploaded (${remainingQuestionsNeeded} more needed)`
                    : `Download ${dynamicXlsxFilename}`
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>
                  {isBlockedByFixedCount
                    ? `Excel Locked (${uniqueCount}/${targetSetSize} Qs)`
                    : `Download ${dynamicXlsxFilename}`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (isBlockedByFixedCount) return;
                  void downloadImagesZip(
                    svgs,
                    diagramFormat,
                    dynamicZipFilename
                  );
                }}
                disabled={questions.length === 0 || isBlockedByFixedCount}
                title={
                  isBlockedByFixedCount
                    ? `Locked until all ${targetSetSize} assigned questions are uploaded (${remainingQuestionsNeeded} more needed)`
                    : `Download ${dynamicZipFilename}`
                }
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FolderArchive className="w-3.5 h-3.5" />
                <span>
                  {isBlockedByFixedCount
                    ? `ZIP Locked (${uniqueCount}/${targetSetSize} Qs)`
                    : `Download ${dynamicZipFilename} (.${diagramFormat})`}
                </span>
              </button>
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => triggerCopy("top-colab", colabScript)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedId === "top-colab" ? (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {copiedId === "top-colab"
                      ? "Copied Colab Cell"
                      : "Copy Colab Script"}
                  </span>
                </button>
              )}
            </div>
          </div>

          {/* 5-Column Target Set Configuration Bar (Locked to Assigned Topics for Contributors) */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-4">
            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-slate-600">
                1. {isContributor ? "Assigned Chapter (Locked)" : "Target Topic (20 JEE Main Topics)"}
              </label>
              {isContributor ? (
                <select
                  value={selectedAssignmentId}
                  onChange={(e) => {
                    const found = activeAssignments.find(
                      (a) => a.id === e.target.value
                    );
                    if (found) handleSelectContributorAssignment(found);
                  }}
                  disabled={activeAssignments.length === 0}
                  className="px-3 py-2 text-xs font-semibold bg-slate-50 border border-slate-200 rounded-lg text-slate-900 disabled:opacity-50"
                >
                  {activeAssignments.length === 0 ? (
                    <option value="">No active chapters assigned</option>
                  ) : (
                    activeAssignments.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.topic} ({a.difficultyMode} · {a.targetSetSize} Qs)
                      </option>
                    ))
                  )}
                </select>
              ) : (
                <select
                  value={topic}
                  onChange={(e) =>
                    handleTopicChange(e.target.value as ApprovedTopic)
                  }
                  className="px-3 py-2 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-slate-900"
                >
                  {APPROVED_TOPICS.map((t, idx) => (
                    <option key={t} value={t}>
                      {idx + 1}. {t}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-slate-600">
                2. Target Difficulty Mode
              </label>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {(
                  [
                    "Easy",
                    "Medium",
                    "Hard",
                    "Mixed 20/60/20",
                  ] as DifficultyMode[]
                ).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    disabled={isContributor}
                    onClick={() => handleDifficultyModeChange(mode)}
                    className={`flex-1 px-2 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      isContributor ? "cursor-not-allowed" : "cursor-pointer"
                    } ${
                      difficultyMode === mode
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    {mode === "Mixed 20/60/20" ? "Mixed" : mode}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-600">
                  3. {isContributor ? "Unique Sequence ID (Auto)" : "Continuous Start Question_ID"}
                </label>
                {isAdmin && (
                  <div className="flex items-center gap-1 text-[11px] font-mono">
                    {(["Q001", "Q021", "Q041"] as const).map((presetId) => (
                      <button
                        key={presetId}
                        type="button"
                        onClick={() => handleApplyStartId(presetId)}
                        className={`px-1.5 py-0.5 rounded transition-colors cursor-pointer ${
                          startId === presetId
                            ? "bg-slate-900 text-white"
                            : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                        }`}
                      >
                        {presetId}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={isContributor ? nextGlobalStartId : startId}
                  disabled={isContributor}
                  onChange={(e) => setStartId(e.target.value.toUpperCase())}
                  onBlur={() => {
                    if (isAdmin) handleApplyStartId(startId);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && isAdmin) handleApplyStartId(startId);
                  }}
                  placeholder="e.g. Q001 / Q021"
                  className="w-full px-3 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900 disabled:opacity-70"
                />
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => handleApplyStartId(startId)}
                    className="px-2.5 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Apply ID
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-slate-600">
                4. Diagram Format ({dynamicZipFilename})
              </label>
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setDiagramFormat("svg")}
                  className={`flex-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    diagramFormat === "svg"
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  .svg (Vector)
                </button>
                <button
                  type="button"
                  onClick={() => setDiagramFormat("png")}
                  className={`flex-1 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    diagramFormat === "png"
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  .png (2x High-DPI)
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-slate-600">
                  5. Language(s)
                </label>
                <select
                  value={languageMode}
                  disabled={isContributor}
                  onChange={(e) =>
                    setLanguageMode(e.target.value as LanguageMode)
                  }
                  className="px-2.5 py-2 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-900 disabled:opacity-70"
                >
                  <option value="en">en ONLY</option>
                  <option value="en+hi">Bilingual en + hi</option>
                </select>
              </div>
              {isAdmin ? (
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-slate-600">
                    Dataset Source
                  </label>
                  <select
                    value={selectedPresetId}
                    onChange={(e) => handleSelectPreset(e.target.value)}
                    className="px-2.5 py-2 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                  >
                    <option value="blank-workspace">
                      Blank (Upload Any PDF/Image)
                    </option>
                    {PRESET_BATCHES.map((b) => (
                      <option key={b.id} value={b.id}>
                        Ref: {b.topic}
                      </option>
                    ))}
                    {selectedPresetId === "custom" && (
                      <option value="custom">Extracted Custom File</option>
                    )}
                  </select>
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <label className="text-xs font-medium text-slate-600">
                    Permissions
                  </label>
                  <div className="px-2.5 py-2 text-[11px] font-mono bg-slate-100 border border-slate-200 rounded-lg text-slate-700 truncate">
                    Add / Delete · Logged
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* ADMIN SET-SIZE RULE & MULTI-UPLOAD ACCUMULATOR CONTROL BAR */}
          {isAdmin ? (
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                  {lockSetSize ? (
                    <Lock className="w-3.5 h-3.5 text-slate-900" />
                  ) : (
                    <Unlock className="w-3.5 h-3.5 text-slate-500" />
                  )}
                  <span>Admin Rule · Target Questions per Set:</span>
                </div>

                <div className="flex items-center gap-1">
                  {([15, 20, 25, 30, 50] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() =>
                        handleUpdateAdminRules({ targetSetSize: sz })
                      }
                      className={`px-2.5 py-1 text-xs font-mono font-semibold rounded-md transition-colors cursor-pointer ${
                        targetSetSize === sz
                          ? "bg-slate-900 text-white"
                          : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-100"
                      }`}
                    >
                      {sz} Qs
                    </button>
                  ))}
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={customSetSizeInput}
                    onChange={(e) => setCustomSetSizeInput(e.target.value)}
                    onBlur={() => {
                      const n = parseInt(customSetSizeInput, 10);
                      if (!isNaN(n) && n >= 1 && n <= 200) {
                        void handleUpdateAdminRules({ targetSetSize: n });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        const n = parseInt(customSetSizeInput, 10);
                        if (!isNaN(n) && n >= 1 && n <= 200) {
                          void handleUpdateAdminRules({ targetSetSize: n });
                        }
                      }
                    }}
                    className="w-16 px-2 py-1 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900 text-center"
                    title="Custom questions per set"
                  />
                </div>

                <button
                  type="button"
                  onClick={() =>
                    handleUpdateAdminRules({ lockSetSize: !lockSetSize })
                  }
                  className={`px-3 py-1 text-xs font-medium rounded-md border transition-colors cursor-pointer ${
                    lockSetSize
                      ? "bg-slate-900 text-white border-slate-900"
                      : "bg-white text-slate-700 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  {lockSetSize
                    ? `Locked: Must Collect ${targetSetSize} Qs Before Generating Set`
                    : "Unlocked: Generate Set After Every Upload"}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 font-mono">
                <span>
                  Active Set: {uniqueCount} / {targetSetSize} Qs
                  {uniqueCount < targetSetSize && lockSetSize
                    ? ` (${targetSetSize - uniqueCount} more needed)`
                    : ""}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Next Set Auto-Starts At:{" "}
                  <strong className="text-slate-900">{nextGlobalStartId}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>Archived Sets: {generatedArchives.length}</span>
              </div>
            </div>
          ) : (
            <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-700 font-mono">
              <div className="flex items-center gap-2">
                <Lock className="w-3.5 h-3.5 text-slate-900" />
                <span>
                  Assigned Set Target: <strong>{targetSetSize} Questions</strong>{" "}
                  ({uniqueCount} / {targetSetSize} collected)
                </span>
              </div>
              <div>
                Next Global Unique ID:{" "}
                <strong className="text-slate-900">{nextGlobalStartId}</strong> ·
                Your Generated Sets: <strong>{generatedArchives.length}</strong>
              </div>
            </div>
          )}

          {accumulationNotice && (
            <div className="border border-amber-300 bg-slate-900 text-white rounded-lg p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-col gap-0.5">
                <span className="font-semibold">
                  {studioAccumulating
                    ? `Fixed ${targetSetSize}-Question Lock Active · Upload More Questions to Generate Files`
                    : "Set Progress & Continuous Unique Sequence Status"}
                </span>
                <span className="text-slate-200">{accumulationNotice}</span>
              </div>
              {studioAccumulating && uniqueCount > 0 && remainingQuestionsNeeded > 0 && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3 py-1.5 text-xs font-semibold bg-white text-slate-900 rounded-md hover:bg-slate-100 cursor-pointer"
                  >
                    Upload Next Image/PDF (+{remainingQuestionsNeeded} More Qs Needed)
                  </button>
                </div>
              )}
            </div>
          )}

          {validationIssues.length > 0 && (
            <div className="border border-amber-200 bg-amber-50/70 rounded-lg p-3 flex flex-col gap-1.5">
              <div className="text-xs font-semibold text-amber-900 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-700" />
                <span>
                  Pre-Upload Validation Checks ({validationIssues.length})
                </span>
              </div>
              <ul className="text-xs text-amber-900 space-y-1 font-mono">
                {validationIssues.map((iss, idx) => (
                  <li key={idx}>
                    Row {iss.rowNumber} ({iss.questionId} · {iss.column}):{" "}
                    {iss.message}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
        )}

        {/* TAB 1: UNIVERSAL PDF/IMAGE INGESTION & 21-COLUMN WORK ORDER GRID */}
        {activeTab === "grid" && (
          <div className="flex flex-col gap-6">
            <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 font-display">
                    Upload Any Physics PDF / Image(s) → Auto-Solve, Sequence (
                    {studioAccumulating
                      ? `Continuing at ${getNextSequentialId(actualEndId)}`
                      : `${startId}+`}
                    ) &amp; Build Matching .xlsx + .zip
                  </h2>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
                    <span>
                      {enforceFixedCount
                        ? `Strict Chapter: "${topic}" · Fixed ${targetSetSize}-Question Rule Active (partial PDFs like 10 Qs will hold and ask for more questions before generating Excel + ZIP)`
                        : "Provider fallback: Gemini → OpenAI GPT-4o"}
                    </span>
                    {lastUsedProvider && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-slate-700 font-medium">
                          Last extraction ran on {lastUsedProvider}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  {/* Server-side AI Provider Segmented Selector */}
                  <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                    {(
                      [
                        { id: "auto", label: "Auto Fallback" },
                        { id: "gemini", label: "Gemini" },
                        { id: "openai", label: "OpenAI GPT-4o" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setAiProvider(opt.id)}
                        className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          aiProvider === opt.id
                            ? "bg-white text-slate-900 shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept="image/*,application/pdf"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => void handlePasteFromClipboardButton()}
                    disabled={isContributor && activeAssignments.length === 0}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    title="Paste copied image / screenshot directly from clipboard (or press Ctrl+V)"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5 text-sky-700" />
                    <span>Paste Image (Ctrl+V)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={isContributor && activeAssignments.length === 0}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <FileUp className="w-3.5 h-3.5" />
                    <span>
                      {uploadedFiles.length > 0
                        ? `Add More Files (${uploadedFiles.length})`
                        : studioAccumulating
                        ? `Upload Next Image/PDF (+${Math.max(
                            0,
                            targetSetSize - uniqueCount
                          )} Qs Remaining)`
                        : "Upload PDF / Images"}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      runExtraction({
                        appendMode:
                          enforceFixedCount &&
                          studioAccumulating &&
                          uniqueCount < targetSetSize,
                      })
                    }
                    disabled={
                      isExtracting ||
                      (isContributor && activeAssignments.length === 0)
                    }
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        isExtracting ? "animate-spin" : ""
                      }`}
                    />
                    <span>
                      {isExtracting
                        ? "Solving & Sequencing..."
                        : studioAccumulating && uniqueCount < targetSetSize
                        ? `Append Next Questions (${getNextSequentialId(
                            actualEndId
                          )}+ · ${uniqueCount}/${targetSetSize})`
                        : `Start / Convert ${targetSetSize}-Q Set (${
                            isContributor ? nextGlobalStartId : startId
                          }+)`}
                    </span>
                  </button>
                  {uniqueCount > 0 && uniqueCount < targetSetSize && !studioAccumulating && (
                    <button
                      type="button"
                      onClick={() => {
                        setStudioAccumulating(true);
                        setAccumulationNotice(
                          `Active partial set (${uniqueCount} / ${targetSetSize} questions: ${actualStartId}–${actualEndId}). Upload or paste your next image/PDF and click "Append Next Questions" to continue from ${getNextSequentialId(
                            actualEndId
                          )}.`
                        );
                      }}
                      className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Continue Adding to This Set ({uniqueCount}/{targetSetSize})
                    </button>
                  )}
                </div>
              </div>

              {aiProvider === "openai" && !providerStatus.openaiConfigured && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Add <code className="font-mono">OPENAI_API_KEY</code> in AI
                  Studio <strong>Settings &gt; Secrets</strong> to run
                  extractions directly on OpenAI GPT-4o or enable automatic
                  fallback when Gemini experiences high demand.
                </p>
              )}

              {/* Direct Copy-Paste / Drag-and-Drop / Upload Box for Images & PDFs */}
              <div
                tabIndex={0}
                onPaste={(e) => {
                  if (handleClipboardPasteEvent(e.clipboardData?.items)) {
                    e.preventDefault();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!(isContributor && activeAssignments.length === 0)) {
                    setIsDraggingFiles(true);
                  }
                }}
                onDragLeave={() => setIsDraggingFiles(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingFiles(false);
                  if (isContributor && activeAssignments.length === 0) return;
                  const dropped = Array.from(e.dataTransfer.files || []);
                  if (dropped.length > 0) {
                    void appendFilesToQueue(dropped, "drop");
                  }
                }}
                className={`border-2 border-dashed rounded-xl px-4 py-3.5 transition-colors flex flex-wrap items-center justify-between gap-3 focus:outline-none focus:border-slate-900 ${
                  isDraggingFiles
                    ? "border-slate-900 bg-slate-100"
                    : "border-slate-200 bg-slate-50/70 hover:border-slate-300"
                } ${
                  isContributor && activeAssignments.length === 0
                    ? "opacity-50 pointer-events-none"
                    : ""
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-lg bg-white border border-slate-200 flex items-center justify-center shrink-0">
                    <ImagePlus className="w-4 h-4 text-slate-700" />
                  </div>
                  <div className="text-xs">
                    <div className="font-semibold text-slate-900">
                      Direct Copy-Paste Images (Ctrl+V / Cmd+V), Drag &amp; Drop, or Upload Image &amp; PDF
                    </div>
                    <div className="text-slate-500 mt-0.5">
                      Screenshot any question &amp; press{" "}
                      <kbd className="px-1.5 py-0.5 bg-white border border-slate-200 rounded font-mono text-[10px] text-slate-700">
                        Ctrl+V
                      </kbd>{" "}
                      anywhere on this tab, or drop multiple PNG / JPG / PDF files here.
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handlePasteFromClipboardButton()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5" />
                    <span>Paste Screenshot</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white hover:bg-slate-100 border border-slate-200 rounded-lg cursor-pointer"
                  >
                    <FileUp className="w-3.5 h-3.5" />
                    <span>Browse Image / PDF</span>
                  </button>
                </div>
              </div>

              {pasteNotice && (
                <p className="text-xs text-sky-900 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2 font-medium">
                  {pasteNotice}
                </p>
              )}

              {uploadedFiles.length > 0 && (
                <div className="flex flex-col gap-2.5 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">
                      Queued Images &amp; PDFs ({uploadedFiles.length})
                    </span>
                    <button
                      type="button"
                      onClick={handleClearUploadedFiles}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-red-600 hover:text-red-700 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Clear All</span>
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2.5">
                    {uploadedFiles.map((f, idx) => {
                      const isImage = f.mimeType.startsWith("image/");
                      return (
                        <div
                          key={`${f.name}-${idx}`}
                          className="relative group flex items-center gap-2 bg-white border border-slate-200 rounded-lg p-1.5 pr-7 max-w-[240px]"
                        >
                          {isImage ? (
                            <img
                              src={`data:${f.mimeType};base64,${f.base64}`}
                              alt={f.name}
                              className="w-10 h-10 object-cover rounded border border-slate-100 shrink-0 bg-slate-100"
                            />
                          ) : (
                            <div className="w-10 h-10 rounded bg-red-50 border border-red-100 flex items-center justify-center shrink-0">
                              <FileText className="w-4 h-4 text-red-600" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div
                              className="font-mono text-[11px] font-medium text-slate-900 truncate"
                              title={f.name}
                            >
                              {f.name}
                            </div>
                            <div className="text-[10px] text-slate-500 uppercase font-mono">
                              {isImage
                                ? f.mimeType.replace("image/", "")
                                : "PDF"}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleRemoveUploadedFile(idx)}
                            className="absolute top-1 right-1 p-1 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer"
                            title={`Delete ${f.name}`}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <textarea
                rows={2}
                value={rawPasteInput}
                disabled={isContributor && activeAssignments.length === 0}
                onChange={(e) => setRawPasteInput(e.target.value)}
                onPaste={(e) => {
                  if (handleClipboardPasteEvent(e.clipboardData?.items)) {
                    e.preventDefault();
                  }
                }}
                placeholder={
                  isContributor && activeAssignments.length === 0
                    ? "All assigned chapters completed & removed. Create/assign a chapter above or request a chapter fix."
                    : "Or paste raw Physics MCQ text / OCR (or Ctrl+V a question screenshot directly) to auto-convert into 21-column rows + standalone SVGs..."
                }
                className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-slate-900 disabled:opacity-50"
              />

              {extractError && (
                <p className="text-xs text-red-600 font-medium">
                  {extractError}
                </p>
              )}
              {shareFeedback && (
                <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2 font-medium">
                  {shareFeedback}
                </p>
              )}
            </section>

            {/* GENERATED SETS ARCHIVE (ALL USERS CAN DOWNLOAD EACH AND EVERY FILE; ONLY ADMIN CAN DELETE) */}
            {generatedArchives.length > 0 && (
              <section className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 font-display">
                      All Generated Files Archive ({generatedArchives.length}{" "}
                      Saved Pairs)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Every completed set has globally unique{" "}
                      <code className="font-mono">Question_ID</code>s and
                      matching <code className="font-mono">.xlsx</code> +{" "}
                      <code className="font-mono">.zip</code> filenames.
                      {isContributor
                        ? " You can download or delete files below (all actions are recorded in the Admin Activity Log)."
                        : " All team-generated sets appear here automatically."}
                    </p>
                  </div>
                  <span className="text-xs font-mono text-slate-600">
                    Next Global Sequence:{" "}
                    <strong className="text-slate-900">
                      {nextGlobalStartId}
                    </strong>
                  </span>
                </div>

                <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-900 text-white font-mono text-[11px]">
                          <th className="py-2.5 px-4">
                            Matching Excel &amp; ZIP Pair
                          </th>
                          <th className="py-2.5 px-4">Topic · Difficulty</th>
                          <th className="py-2.5 px-4">
                            Unique Question_IDs
                          </th>
                          <th className="py-2.5 px-4">
                            Created By
                          </th>
                          <th className="py-2.5 px-4 text-right">
                            Download
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {generatedArchives.map((arch) => (
                          <tr key={arch.id} className="hover:bg-slate-50">
                            <td className="py-2.5 px-4 font-mono">
                              <div className="font-semibold text-slate-900">
                                {arch.xlsxFilename}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {arch.zipFilename} ({arch.svgCount} SVGs)
                              </div>
                            </td>
                            <td className="py-2.5 px-4 text-slate-700">
                              {arch.topic} · {arch.difficultyMode}
                            </td>
                            <td className="py-2.5 px-4 font-mono tabular-nums text-slate-900">
                              {arch.startId}–{arch.endId} (
                              {arch.uniqueQuestionCount} Qs)
                            </td>
                            <td className="py-2.5 px-4 text-slate-600 text-[11px]">
                              <div className="font-semibold text-slate-800">
                                {arch.createdByName
                                  ? `${arch.createdByName}${
                                      arch.createdByUsername
                                        ? ` (@${arch.createdByUsername})`
                                        : ""
                                    }`
                                  : arch.senderName || "Portal User"}
                              </div>
                              <div className="text-slate-500">
                                Web Portal ·{" "}
                                {new Date(arch.createdAt).toLocaleTimeString()}
                                {arch.sharedWithAdmin ? " · Shared w/ Admin" : ""}
                              </div>
                            </td>
                            <td className="py-2.5 px-4 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleDownloadArchivedFile(arch.id, "both")
                                  }
                                  className="px-2.5 py-1 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded cursor-pointer"
                                >
                                  .xlsx + .zip
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleDownloadArchivedFile(arch.id, "xlsx")
                                  }
                                  className="px-2 py-1 text-xs font-mono text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                                >
                                  .xlsx
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleDownloadArchivedFile(arch.id, "zip")
                                  }
                                  className="px-2 py-1 text-xs font-mono text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                                >
                                  .zip
                                </button>
                                {isContributor && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleShareArchiveWithAdmin(arch.id)
                                    }
                                    className="inline-flex items-center gap-1 px-2 py-1 text-xs font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded cursor-pointer"
                                    title="Share & forward to Admin"
                                  >
                                    <Share2 className="w-3 h-3" />
                                    <span>Share to Admin</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleDownloadArchivedFile(arch.id, "load")
                                  }
                                  className="px-2 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                                >
                                  Open
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteArchive(arch.id)}
                                  className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                                  title="Delete archived set"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
              </section>
            )}

            {/* 21-Column Spreadsheet Table + Row Inspector */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
                <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <h2 className="text-sm font-bold text-slate-900 font-display">
                      Template Sheet ({filteredQuestions.length} Rows ·{" "}
                      {uniqueCount} / {targetSetSize} Unique IDs)
                    </h2>
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filter by ID, text, or formula..."
                      className="px-2.5 py-1 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-800 w-52 focus:outline-none focus:border-slate-900"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md">
                      {(["ALL", "Easy", "Medium", "Hard"] as const).map(
                        (df) => (
                          <button
                            key={df}
                            type="button"
                            onClick={() => setDifficultyFilter(df)}
                            className={`px-2 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                              difficultyFilter === df
                                ? "bg-white text-slate-900 shadow-2xs"
                                : "text-slate-600 hover:text-slate-900"
                            }`}
                          >
                            {df}
                          </button>
                        )
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={handleAddBlankQuestion}
                      disabled={uniqueCount >= targetSetSize}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Row</span>
                    </button>
                  </div>
                </div>

                {filteredQuestions.length === 0 ? (
                  <div className="p-10 text-center flex flex-col items-center gap-3">
                    <p className="text-sm font-medium text-slate-700">
                      Workspace is ready for your PDF or Image upload.
                    </p>
                    <p className="text-xs text-slate-500 max-w-md">
                      Upload a PDF/image above, drag &amp; drop files, or press{" "}
                      <strong>Ctrl+V</strong> to paste a screenshot directly.
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isContributor && activeAssignments.length === 0}
                        onClick={() => void handlePasteFromClipboardButton()}
                        className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-800 bg-sky-50 border border-sky-200 rounded-lg hover:bg-sky-100 disabled:opacity-40 cursor-pointer"
                      >
                        <ClipboardPaste className="w-3.5 h-3.5" />
                        <span>Paste Image (Ctrl+V)</span>
                      </button>
                      <button
                        type="button"
                        disabled={isContributor && activeAssignments.length === 0}
                        onClick={() => fileInputRef.current?.click()}
                        className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 cursor-pointer"
                      >
                        Select PDF / Image
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-900 text-white font-mono text-[11px] border-b border-slate-800">
                          <th className="py-2.5 px-3 whitespace-nowrap">
                            A: Question_ID
                          </th>
                          <th className="py-2.5 px-3 whitespace-nowrap">
                            E: Topic
                          </th>
                          <th className="py-2.5 px-3 whitespace-nowrap">
                            F/G: Diff · Lang
                          </th>
                          <th className="py-2.5 px-3 min-w-[240px]">
                            H: Question
                          </th>
                          <th className="py-2.5 px-3 whitespace-nowrap">
                            I–L: Max Len
                          </th>
                          <th className="py-2.5 px-3 whitespace-nowrap text-center">
                            M: Ans
                          </th>
                          <th className="py-2.5 px-3 whitespace-nowrap">
                            O–T: Linked Diagrams
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {filteredQuestions.map((q, rIdx) => {
                          const isSelected = q.Question_ID === selectedQid;
                          const maxOptLen = Math.max(
                            q.Option_A.length,
                            q.Option_B.length,
                            q.Option_C.length,
                            q.Option_D.length
                          );
                          const linkedFiles = [
                            q.Image_File,
                            q.OptA_Image_File,
                            q.OptB_Image_File,
                            q.OptC_Image_File,
                            q.OptD_Image_File,
                            q.Explanation_Image_File,
                          ]
                            .filter(Boolean)
                            .map((f) =>
                              formatFilenameForMode(f, diagramFormat)
                            );

                          return (
                            <tr
                              key={`${q.Question_ID}-${q.Language}-${rIdx}`}
                              onClick={() => setSelectedQid(q.Question_ID)}
                              className={`cursor-pointer transition-colors ${
                                isSelected
                                  ? "bg-slate-100/90 font-medium"
                                  : "hover:bg-slate-50"
                              }`}
                            >
                              <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap text-slate-900">
                                {q.Question_ID}
                                {q.sourceRef && (
                                  <span className="text-slate-400 ml-1.5">
                                    ({q.sourceRef})
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap text-slate-600 max-w-[150px] truncate">
                                {q.Topic}
                              </td>
                              <td className="py-2.5 px-3 whitespace-nowrap text-slate-700 font-mono text-[11px]">
                                {q.Difficulty} · {q.Language}
                              </td>
                              <td className="py-2.5 px-3 text-slate-800 line-clamp-2">
                                {q.Question}
                              </td>
                              <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap text-slate-600">
                                {maxOptLen} / 200 ch
                              </td>
                              <td className="py-2.5 px-3 font-mono font-bold text-center text-slate-900">
                                {q.Correct_Ans}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                                {linkedFiles.length > 0
                                  ? linkedFiles.join(", ")
                                  : "—"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              {activeQuestion && (
                <aside className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-4">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900 font-display">
                        Inspector · {activeQuestion.Question_ID} (
                        {activeQuestion.Language})
                      </h3>
                      <p className="text-xs text-slate-500">
                        {activeQuestion.formulaNote ||
                          "Verified 21-column row & linked SVG assets"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleDeleteQuestion(activeQuestion.Question_ID)
                      }
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded-md transition-colors cursor-pointer"
                      title="Delete question row"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-slate-600">
                      Col H: Question Stem
                    </label>
                    <textarea
                      rows={3}
                      value={activeQuestion.Question}
                      onChange={(e) =>
                        handleUpdateQuestionField(
                          activeQuestion.Question_ID,
                          activeQuestion.Language,
                          "Question",
                          e.target.value
                        )
                      }
                      className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    {(
                      [
                        { key: "Option_A", label: "Col I: Option_A" },
                        { key: "Option_B", label: "Col J: Option_B" },
                        { key: "Option_C", label: "Col K: Option_C" },
                        { key: "Option_D", label: "Col L: Option_D" },
                      ] as const
                    ).map((opt) => {
                      const val = activeQuestion[opt.key];
                      return (
                        <div key={opt.key} className="flex flex-col gap-1">
                          <div className="flex items-center justify-between text-[11px] text-slate-500">
                            <span>{opt.label}</span>
                            <span className="font-mono tabular-nums">
                              {val.length}/200
                            </span>
                          </div>
                          <input
                            type="text"
                            value={val}
                            onChange={(e) =>
                              handleUpdateQuestionField(
                                activeQuestion.Question_ID,
                                activeQuestion.Language,
                                opt.key,
                                e.target.value
                              )
                            }
                            className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900"
                          />
                        </div>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div className="flex flex-col gap-1">
                      <label className="text-xs font-medium text-slate-600">
                        Col M: Correct_Ans
                      </label>
                      <select
                        value={activeQuestion.Correct_Ans}
                        onChange={(e) =>
                          handleUpdateQuestionField(
                            activeQuestion.Question_ID,
                            activeQuestion.Language,
                            "Correct_Ans",
                            e.target.value
                          )
                        }
                        className="px-2.5 py-1.5 text-xs font-mono font-bold bg-slate-50 border border-slate-200 rounded-md text-slate-900"
                      >
                        <option value="A">A</option>
                        <option value="B">B</option>
                        <option value="C">C</option>
                        <option value="D">D</option>
                      </select>
                    </div>
                    <div className="flex flex-col gap-1">
                      <label className="text-xs font-medium text-slate-600">
                        Col F: Difficulty
                      </label>
                      <select
                        value={activeQuestion.Difficulty}
                        onChange={(e) =>
                          handleUpdateQuestionField(
                            activeQuestion.Question_ID,
                            activeQuestion.Language,
                            "Difficulty",
                            e.target.value
                          )
                        }
                        className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900"
                      >
                        <option value="Easy">Easy</option>
                        <option value="Medium">Medium</option>
                        <option value="Hard">Hard</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-slate-600">
                      Col N: Verified Step-by-Step Explanation
                    </label>
                    <textarea
                      rows={3}
                      value={activeQuestion.Explanation}
                      onChange={(e) =>
                        handleUpdateQuestionField(
                          activeQuestion.Question_ID,
                          activeQuestion.Language,
                          "Explanation",
                          e.target.value
                        )
                      }
                      className="px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                    />
                  </div>

                  <div className="flex flex-col gap-2 pt-2 border-t border-slate-100">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-700">
                        Cols O–T: Linked Diagram Preview
                      </span>
                      <button
                        type="button"
                        onClick={() => setActiveTab("svg-studio")}
                        className="text-xs text-slate-600 underline hover:text-slate-900 cursor-pointer"
                      >
                        Open in SVG Studio
                      </button>
                    </div>

                    {activeQuestion.Image_File &&
                      svgs[
                        activeQuestion.Image_File.replace(/\.png$/i, ".svg")
                      ] && (
                        <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 flex flex-col items-center gap-1.5">
                          <span className="text-[11px] font-mono text-slate-500">
                            Col O (Image_File):{" "}
                            {formatFilenameForMode(
                              activeQuestion.Image_File,
                              diagramFormat
                            )}
                          </span>
                          <div
                            className="w-full flex justify-center overflow-hidden"
                            dangerouslySetInnerHTML={{
                              __html: sanitizeSvgXml(
                                svgs[
                                  activeQuestion.Image_File.replace(
                                    /\.png$/i,
                                    ".svg"
                                  )
                                ]
                              ),
                            }}
                          />
                        </div>
                      )}

                    {activeQuestion.OptA_Image_File && (
                      <div className="grid grid-cols-2 gap-2">
                        {(
                          [
                            {
                              col: "OptA_Image_File",
                              file: activeQuestion.OptA_Image_File,
                            },
                            {
                              col: "OptB_Image_File",
                              file: activeQuestion.OptB_Image_File,
                            },
                            {
                              col: "OptC_Image_File",
                              file: activeQuestion.OptC_Image_File,
                            },
                            {
                              col: "OptD_Image_File",
                              file: activeQuestion.OptD_Image_File,
                            },
                          ] as const
                        ).map((item) => {
                          const key = item.file.replace(/\.png$/i, ".svg");
                          if (!item.file || !svgs[key]) return null;
                          return (
                            <div
                              key={item.col}
                              className="bg-slate-50 border border-slate-200 rounded-lg p-2 flex flex-col items-center gap-1"
                            >
                              <span className="text-[10px] font-mono text-slate-500">
                                {formatFilenameForMode(
                                  item.file,
                                  diagramFormat
                                )}
                              </span>
                              <div
                                className="w-full flex justify-center [&>svg]:max-w-full [&>svg]:h-auto"
                                dangerouslySetInnerHTML={{
                                  __html: sanitizeSvgXml(svgs[key]),
                                }}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {!activeQuestion.Image_File &&
                      !activeQuestion.OptA_Image_File && (
                        <p className="text-xs text-slate-400">
                          No diagram linked to {activeQuestion.Question_ID}.
                        </p>
                      )}
                  </div>
                </aside>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: TELEGRAM BOT EASY UPLOAD INBOX & BUNDLE DELIVERY (ADMIN ONLY) */}
        {isAdmin && activeTab === "telegram" && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left 8 Cols: Incoming Telegram Files & One-Click Load/Extract */}
            <section className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 font-display">
                    Telegram Bot Upload Inbox ({telegramItems.length})
                  </h2>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
                    <span>
                      Bot Token:{" "}
                      {providerStatus.telegramConfigured
                        ? "Connected (24/7 Auto-Polling + Auto-Reply Active)"
                        : "Not set in Settings > Secrets"}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Auto-replies in Telegram with{" "}
                      <code className="font-mono text-slate-700">.xlsx</code>{" "}
                      &amp;{" "}
                      <code className="font-mono text-slate-700">
                        images.zip
                      </code>
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSyncTelegram}
                    disabled={isSyncingTelegram}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        isSyncingTelegram ? "animate-spin" : ""
                      }`}
                    />
                    <span>
                      {isSyncingTelegram
                        ? "Syncing Telegram..."
                        : "Sync Telegram Messages"}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={handleRegisterTelegramWebhook}
                    disabled={isRegisteringWebhook}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <span>
                      {isRegisteringWebhook
                        ? "Resetting..."
                        : "Reset Stuck Webhook → Auto-Poll"}
                    </span>
                  </button>
                </div>
              </div>

              {(telegramNotice || telegramError) && (
                <div className="px-5 pt-4">
                  {telegramNotice && (
                    <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                      {telegramNotice}
                    </p>
                  )}
                  {telegramError && (
                    <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                      {telegramError}
                    </p>
                  )}
                </div>
              )}

              {telegramItems.length === 0 ? (
                <div className="p-10 text-center flex flex-col items-center gap-2.5">
                  <p className="text-sm font-medium text-slate-800">
                    No files queued from Telegram yet.
                  </p>
                  <p className="text-xs text-slate-500 max-w-md">
                    Once <code className="font-mono">TELEGRAM_BOT_TOKEN</code>{" "}
                    is added in <strong>Settings &gt; Secrets</strong>, the
                    server automatically polls your bot every 4 seconds, solves
                    any Physics photo/PDF you send, and replies directly in
                    Telegram with <code className="font-mono">.xlsx</code> and{" "}
                    <code className="font-mono">images.zip</code>. Your recent
                    Telegram screenshot batch (
                    <strong>PAC103–PAC109, NEET 2020–2022</strong>) is also
                    pre-loaded in the main grid right now.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto mt-2">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-900 text-white font-mono text-[11px]">
                        <th className="py-2.5 px-4">File / Message</th>
                        <th className="py-2.5 px-4">Sender · Chat ID</th>
                        <th className="py-2.5 px-4">
                          Auto-Reply Status &amp; Summary
                        </th>
                        <th className="py-2.5 px-4 text-right">Size</th>
                        <th className="py-2.5 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {telegramItems.map((item) => (
                        <tr key={item.id} className="hover:bg-slate-50">
                          <td className="py-3 px-4">
                            <div className="font-mono font-medium text-slate-900">
                              {item.fileName}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {item.mimeType} ·{" "}
                              {new Date(item.receivedAt).toLocaleTimeString()}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            <div className="text-slate-800">
                              {item.senderName}
                            </div>
                            <div className="font-mono text-[11px] text-slate-500 tabular-nums">
                              {item.chatId}
                            </div>
                          </td>
                          <td className="py-3 px-4 text-slate-600 max-w-[260px]">
                            <div className="font-medium text-slate-900">
                              {item.autoReplyStatus === "completed"
                                ? "Sent matching .xlsx + .zip to Telegram"
                                : item.autoReplyStatus === "accumulating"
                                ? "Accumulating Set (Waiting for next image/PDF)"
                                : item.autoReplyStatus === "failed"
                                ? "Auto-reply error (click Extract Now)"
                                : "Processing in background..."}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">
                              {item.autoReplySummary ||
                                item.caption ||
                                item.textContent ||
                                "—"}
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-right text-slate-600">
                            {Math.max(1, Math.round(item.sizeBytes / 1024))} KB
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  handleLoadTelegramItem(item, true)
                                }
                                className="px-2.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
                              >
                                {item.hasExtractedBundle
                                  ? "Open in Grid"
                                  : "Extract Now"}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handleLoadTelegramItem(item, false)
                                }
                                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                              >
                                Queue
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handleDeleteTelegramItem(item.id)
                                }
                                className="p-1.5 text-slate-400 hover:text-red-600 cursor-pointer"
                                title="Remove from inbox"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Right 4 Cols: Setup Instructions & Send Finished Bundle Back to Telegram */}
            <aside className="lg:col-span-4 flex flex-col gap-5">
              {/* Team Access & Multi-User Permissions Card */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-3.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900 font-display">
                    Team Access &amp; Multi-User Permissions
                  </h3>
                  <span className="text-[11px] font-mono text-slate-500">
                    {teamRestrictEnabled ? "Allowlist Mode" : "Open Team Mode"}
                  </span>
                </div>

                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => handleSetTeamAccessMode(false)}
                    className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                      !teamRestrictEnabled
                        ? "bg-white text-slate-900 shadow-xs font-semibold"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Open to Any Team Link
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSetTeamAccessMode(true)}
                    className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                      teamRestrictEnabled
                        ? "bg-white text-slate-900 shadow-xs font-semibold"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Approved IDs Only ({teamMembers.length})
                  </button>
                </div>

                <p className="text-xs text-slate-500">
                  {teamRestrictEnabled
                    ? "Only approved Telegram Chat IDs (individual team members or your shared Team Telegram Group) can upload photos/PDFs. Anyone can send /myid to the bot to get their Chat ID."
                    : "Any team member with your bot link (t.me/QuestionBankGradexBot) or any Telegram Group where you add the bot can upload Physics photos/PDFs and receive .xlsx + images.zip."}
                </p>

                <div className="flex flex-col gap-2 pt-1 border-t border-slate-100">
                  <label className="text-xs font-medium text-slate-600">
                    Authorize Team Member or Group Chat ID
                  </label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newMemberChatId}
                      onChange={(e) => setNewMemberChatId(e.target.value)}
                      placeholder="Chat ID (e.g. 582910421 or -100...)"
                      className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-900"
                    />
                    <input
                      type="text"
                      value={newMemberLabel}
                      onChange={(e) => setNewMemberLabel(e.target.value)}
                      placeholder="Name / Role"
                      className="w-28 px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900"
                    />
                    <button
                      type="button"
                      onClick={handleAddTeamMember}
                      className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Add
                    </button>
                  </div>
                </div>

                {teamMembers.length > 0 && (
                  <div className="flex flex-col gap-1.5 max-h-40 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                    {teamMembers.map((m) => (
                      <div
                        key={m.chatId}
                        className="px-3 py-2 flex items-center justify-between text-xs"
                      >
                        <div>
                          <span className="font-mono font-semibold text-slate-900">
                            {m.chatId}
                          </span>
                          <span className="text-slate-500 ml-2">
                            · {m.label}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveTeamMember(m.chatId)}
                          className="text-slate-400 hover:text-red-600 cursor-pointer"
                          title="Remove Chat ID"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {teamEnvString && (
                  <div className="flex items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 text-[11px] font-mono text-slate-600">
                    <span className="truncate">
                      TELEGRAM_ALLOWED_CHAT_IDS={teamEnvString}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        triggerCopy("team-env", teamEnvString)
                      }
                      className="text-slate-900 font-semibold hover:underline shrink-0 cursor-pointer"
                    >
                      {copiedId === "team-env" ? "Copied" : "Copy IDs"}
                    </button>
                  </div>
                )}
              </div>

              {/* Deliver Finished .xlsx + images.zip Back to Telegram */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-3">
                <h3 className="text-sm font-bold text-slate-900 font-display">
                  Send Finished Bundle Back to Telegram
                </h3>
                <p className="text-xs text-slate-500">
                  Deliver{" "}
                  <code className="font-mono text-slate-800">
                    {dynamicXlsxFilename}
                  </code>{" "}
                  and{" "}
                  <code className="font-mono text-slate-800">
                    {dynamicZipFilename}
                  </code>{" "}
                  straight to your phone or desktop Telegram chat.
                </p>
                <div className="flex flex-col gap-1">
                  <label className="text-xs font-medium text-slate-600">
                    Target Telegram Chat ID
                  </label>
                  <input
                    type="text"
                    value={lastTelegramChatId}
                    onChange={(e) => setLastTelegramChatId(e.target.value)}
                    placeholder="Auto-filled when you sync a message"
                    className="px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleSendBundleToTelegram}
                  disabled={isSendingToTelegram || questions.length === 0}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-lg transition-colors cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>
                    {isSendingToTelegram
                      ? "Sending Documents..."
                      : "Send Matching .xlsx + .zip to Telegram"}
                  </span>
                </button>
              </div>

              {/* Clean Secrets Setup Checklist (No API key input boxes in UI) */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-3">
                <h3 className="text-sm font-bold text-slate-900 font-display">
                  Secrets Configuration (Settings &gt; Secrets)
                </h3>
                <ol className="text-xs text-slate-600 space-y-2 list-decimal pl-4">
                  <li>
                    <strong>OpenAI Fallback:</strong> Add{" "}
                    <code className="font-mono text-slate-900">
                      OPENAI_API_KEY
                    </code>{" "}
                    in AI Studio <strong>Settings &gt; Secrets</strong>. Status:{" "}
                    <span className="font-semibold text-slate-900">
                      {providerStatus.openaiConfigured
                        ? "Configured"
                        : "Not set"}
                    </span>
                    .
                  </li>
                  <li>
                    <strong>Telegram Bot:</strong> Message{" "}
                    <code className="font-mono text-slate-900">@BotFather</code>{" "}
                    on Telegram → <code className="font-mono">/newbot</code> →
                    copy the token and save it as{" "}
                    <code className="font-mono text-slate-900">
                      TELEGRAM_BOT_TOKEN
                    </code>{" "}
                    in <strong>Settings &gt; Secrets</strong>. Status:{" "}
                    <span className="font-semibold text-slate-900">
                      {providerStatus.telegramConfigured
                        ? "Configured"
                        : "Not set"}
                    </span>
                    .
                  </li>
                  <li>
                    <strong>Optional Security Hardening:</strong> Set{" "}
                    <code className="font-mono text-slate-900">
                      TELEGRAM_WEBHOOK_SECRET
                    </code>{" "}
                    and{" "}
                    <code className="font-mono text-slate-900">
                      TELEGRAM_ALLOWED_CHAT_IDS
                    </code>{" "}
                    (your numeric chat ID) in Secrets to lock uploads strictly
                    to your own Telegram account.
                  </li>
                </ol>
              </div>
            </aside>
          </div>
        )}

        {/* TAB 3: PUBLICATION-GRADE SVG DIAGRAM STUDIO */}
        {activeTab === "svg-studio" && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-4">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 font-display">
                    Publication-Grade Diagram Bundle ({dynamicZipFilename})
                  </h2>
                  <p className="text-xs text-slate-500">
                    Every diagram is dynamically keyed to its{" "}
                    <code className="font-mono">Question_ID</code> with exact
                    polarities, crisp typography, and zero disconnected wires.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (isBlockedByFixedCount) return;
                    void downloadImagesZip(
                      svgs,
                      diagramFormat,
                      dynamicZipFilename
                    );
                  }}
                  disabled={
                    Object.keys(svgs).length === 0 || isBlockedByFixedCount
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-lg transition-colors cursor-pointer"
                >
                  <FolderArchive className="w-3.5 h-3.5" />
                  <span>
                    {isBlockedByFixedCount
                      ? `ZIP Locked (${uniqueCount}/${targetSetSize} Qs)`
                      : `Download ${dynamicZipFilename} (${
                          Object.keys(svgs).length
                        } .${diagramFormat})`}
                  </span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {Object.entries(svgs).map(([filename, xml]) => {
                  const isSelected = filename === selectedSvgKey;
                  const outName = formatFilenameForMode(
                    filename,
                    diagramFormat
                  );
                  return (
                    <div
                      key={filename}
                      onClick={() => setSelectedSvgKey(filename)}
                      className={`border rounded-xl p-3.5 flex flex-col gap-2.5 cursor-pointer transition-colors ${
                        isSelected
                          ? "border-slate-900 bg-slate-50"
                          : "border-slate-200 hover:border-slate-300 bg-white"
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono text-xs font-semibold text-slate-900">
                          {outName}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                          {xml.length} B
                        </span>
                      </div>
                      <div
                        className="w-full flex items-center justify-center bg-white border border-slate-100 rounded-lg p-2 min-h-[140px] [&>svg]:max-w-full [&>svg]:h-auto"
                        dangerouslySetInnerHTML={{
                          __html: sanitizeSvgXml(xml),
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            </section>

            <aside className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-5">
              <div className="flex flex-col gap-2.5 border-b border-slate-100 pb-4">
                <h3 className="text-sm font-bold text-slate-900 font-display">
                  Generate New Technical SVG Diagram
                </h3>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newSvgFilename}
                    onChange={(e) => setNewSvgFilename(e.target.value)}
                    placeholder={`Filename (e.g. ${actualStartId}.svg)`}
                    className="w-36 px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-900"
                  />
                  <input
                    type="text"
                    value={svgPromptInput}
                    onChange={(e) => setSvgPromptInput(e.target.value)}
                    placeholder="Describe circuit, graph, ray diagram, or Vernier scale..."
                    className="flex-1 px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md text-slate-900"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleGenerateCustomSvg}
                  disabled={isGeneratingSvg}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors cursor-pointer"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${
                      isGeneratingSvg ? "animate-spin" : ""
                    }`}
                  />
                  <span>
                    {isGeneratingSvg
                      ? "Rendering Vector Geometry..."
                      : "Generate Standalone SVG"}
                  </span>
                </button>
                {svgGenError && (
                  <p className="text-xs text-red-600">{svgGenError}</p>
                )}
              </div>

              {selectedSvgKey && svgs[selectedSvgKey] && (
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold font-mono text-slate-900">
                      Editing: {selectedSvgKey}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        triggerCopy("svg-xml", svgs[selectedSvgKey])
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      {copiedId === "svg-xml" ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {copiedId === "svg-xml" ? "Copied XML" : "Copy Raw SVG"}
                      </span>
                    </button>
                  </div>

                  <div
                    className="w-full flex items-center justify-center bg-slate-50 border border-slate-200 rounded-lg p-3 [&>svg]:max-w-full [&>svg]:h-auto"
                    dangerouslySetInnerHTML={{
                      __html: sanitizeSvgXml(svgs[selectedSvgKey]),
                    }}
                  />

                  <textarea
                    rows={10}
                    value={svgs[selectedSvgKey]}
                    onChange={(e) =>
                      setSvgs((prev) => ({
                        ...prev,
                        [selectedSvgKey]: e.target.value,
                      }))
                    }
                    className="w-full p-3 text-[11px] font-mono bg-slate-900 text-slate-100 rounded-lg focus:outline-none"
                  />
                </div>
              )}
            </aside>
          </div>
        )}

        {/* TAB 4: SECTION 8 REQUIRED OUTPUT FORMAT (AUDIT TABLE + COLAB CELL + TSV) */}
        {isAdmin && activeTab === "export-colab" && (
          <div className="flex flex-col gap-6">
            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-bold text-slate-900 font-display">
                    1. Verified Answer Key &amp; Audit Table ({actualStartId}–
                    {actualEndId})
                  </h2>
                  <p className="text-xs text-slate-500">
                    Matches Section 8 Deliverable #1:{" "}
                    <code className="font-mono">
                      Question_ID | Source # | Difficulty | Correct_Ans | Linked
                      Image Files | Key Formula
                    </code>
                  </p>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-900 text-white font-mono text-[11px]">
                      <th className="py-2.5 px-4 whitespace-nowrap">
                        Question_ID
                      </th>
                      <th className="py-2.5 px-4 whitespace-nowrap">
                        Source #
                      </th>
                      <th className="py-2.5 px-4 whitespace-nowrap">
                        Difficulty
                      </th>
                      <th className="py-2.5 px-4 whitespace-nowrap text-center">
                        Correct_Ans
                      </th>
                      <th className="py-2.5 px-4 whitespace-nowrap">
                        Linked Image Files
                      </th>
                      <th className="py-2.5 px-4">
                        Key Formula / First-Principles Verification
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {auditRows.map((q) => {
                      const linked = [
                        q.Image_File,
                        q.OptA_Image_File,
                        q.OptB_Image_File,
                        q.OptC_Image_File,
                        q.OptD_Image_File,
                        q.Explanation_Image_File,
                      ]
                        .filter(Boolean)
                        .map((f) => formatFilenameForMode(f, diagramFormat));

                      return (
                        <tr key={q.Question_ID} className="hover:bg-slate-50">
                          <td className="py-2.5 px-4 font-mono font-semibold text-slate-900 tabular-nums">
                            {q.Question_ID}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-slate-600 tabular-nums">
                            {q.sourceRef || "—"}
                          </td>
                          <td className="py-2.5 px-4 text-slate-700">
                            {q.Difficulty}
                          </td>
                          <td className="py-2.5 px-4 font-mono font-bold text-center text-slate-900">
                            {q.Correct_Ans}
                          </td>
                          <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600">
                            {linked.length > 0 ? linked.join(", ") : "None"}
                          </td>
                          <td className="py-2.5 px-4 text-slate-700">
                            {q.formulaNote || q.Explanation}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
              <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 font-display">
                      2. Self-Contained Google Colab Python Cell
                    </h2>
                    <p className="text-xs text-slate-500">
                      Builds &amp; auto-downloads{" "}
                      <code className="font-mono text-slate-800">
                        {dynamicXlsxFilename}
                      </code>{" "}
                      and <code className="font-mono">images.zip</code> with
                      sequential ID assertions.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => triggerCopy("colab-code", colabScript)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedId === "colab-code" ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {copiedId === "colab-code"
                        ? "Copied Colab Cell"
                        : "Copy Colab Script"}
                    </span>
                  </button>
                </div>
                <pre className="w-full p-4 text-[11px] font-mono bg-slate-900 text-slate-100 rounded-lg overflow-x-auto max-h-[500px]">
                  {colabScript}
                </pre>
              </section>

              <section className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 font-display">
                      Direct Copy-Paste 21-Column TSV (Columns A–U)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Click Copy, select cell A1 in Excel or Google Sheets, and
                      press Ctrl + V.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => triggerCopy("tsv-block", tsvWithHeader)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {copiedId === "tsv-block" ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {copiedId === "tsv-block"
                        ? "Copied TSV"
                        : "Copy TSV (A1)"}
                    </span>
                  </button>
                </div>
                <pre className="w-full p-4 text-[11px] font-mono bg-slate-900 text-slate-100 rounded-lg overflow-x-auto max-h-[500px]">
                  {tsvWithHeader}
                </pre>

                <div className="border-t border-slate-100 pt-3 mt-1">
                  <div className="text-xs font-semibold text-slate-700 mb-2">
                    Locked 21-Column Template Mapping (A1:U1)
                  </div>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] font-mono text-slate-600">
                    {EXCEL_HEADERS.map((h, i) => (
                      <span key={h}>
                        {String.fromCharCode(65 + i)}: {h}
                      </span>
                    ))}
                  </div>
                </div>
              </section>
            </div>
          </div>
        )}

        {/* TAB 5: REUSABLE MASTER PROMPT & TECHNICAL REVIEW */}
        {isAdmin && activeTab === "master-prompt" && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900 font-display">
                    Universal Master Prompt (Sections 1–8 Locked)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Dynamically populated with Topic ({topic}), Difficulty (
                    {difficultyMode}), Language ({languageMode}), Start ID (
                    {startId}), and Format (.{diagramFormat}).
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    triggerCopy("master-prompt", masterPromptText)
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedId === "master-prompt" ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {copiedId === "master-prompt"
                      ? "Copied Master Prompt"
                      : "Copy Master Prompt"}
                  </span>
                </button>
              </div>

              <pre className="w-full p-5 text-xs font-mono bg-slate-900 text-slate-100 rounded-xl overflow-x-auto whitespace-pre-wrap leading-relaxed max-h-[620px]">
                {masterPromptText}
              </pre>
            </section>

            <aside className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col gap-4">
              <div className="border-b border-slate-100 pb-3">
                <h3 className="text-base font-bold text-slate-900 font-display">
                  Specification Review &amp; Hardened Edge Cases
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Audit of your 8-section prompt against backend MySQL,
                  Hibernate, and multi-batch work order constraints.
                </p>
              </div>

              <div className="flex flex-col gap-3.5 text-xs text-slate-700 leading-relaxed">
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg flex flex-col gap-1">
                  <span className="font-semibold text-slate-900">
                    01. Dynamic Question_ID &amp; Diagram Filename Sync
                    (Verified)
                  </span>
                  <p>
                    Starting IDs (<code className="font-mono">Q001</code>,{" "}
                    <code className="font-mono">Q021</code>,{" "}
                    <code className="font-mono">Q041</code>) automatically
                    re-key all linked diagrams (
                    <code className="font-mono">&lt;Question_ID&gt;_A.svg</code>
                    ) and verify unbroken <code className="font-mono">+1</code>{" "}
                    sequencing in Python.
                  </p>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg flex flex-col gap-1">
                  <span className="font-semibold text-slate-900">
                    02. Partial Sets (&lt; 20 Questions) in Mixed 20/60/20
                  </span>
                  <p>
                    Uses exact <code className="font-mono">4 / 12 / 4</code> for
                    20 questions and{" "}
                    <code className="font-mono">
                      round(0.20*N) Easy, round(0.20*N) Hard, remainder Medium
                    </code>{" "}
                    when <code className="font-mono">N &lt; 20</code>.
                  </p>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg flex flex-col gap-1">
                  <span className="font-semibold text-slate-900">
                    03. Bilingual (en + hi) Shared Image Links
                  </span>
                  <p>
                    Consecutive <code className="font-mono">en</code> and{" "}
                    <code className="font-mono">hi</code> rows share the exact
                    same <code className="font-mono">Question_ID</code> and
                    diagram filenames in columns{" "}
                    <code className="font-mono">O–T</code>.
                  </p>
                </div>

                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg flex flex-col gap-1">
                  <span className="font-semibold text-slate-900">
                    04. Namespaced SVG &lt;defs&gt; IDs &amp; Safe Rendering
                  </span>
                  <p>
                    All gradient and marker IDs are prefixed by{" "}
                    <code className="font-mono">Question_ID</code> to avoid DOM
                    collisions, and browser previews sanitize SVG markup before
                    display.
                  </p>
                </div>
              </div>
            </aside>
          </div>
        )}
      </div>
    </div>
  );
}
