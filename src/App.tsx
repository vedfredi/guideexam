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
  ApprovedSubject,
  ApprovedTopic,
  buildColabPythonScript,
  buildMasterPrompt,
  DiagramFormat,
  DifficultyLevel,
  DifficultyMode,
  EXCEL_HEADERS,
  getCatalogChaptersFor,
  getCatalogCourses,
  getCatalogSubjectsForCourse,
  getCourseForTopic,
  getMathWorkOrderCode,
  getRecommendedSetSize,
  getSubjectForTopic,
  LanguageMode,
  PRESET_BATCHES,
  QuestionRow,
  setDynamicCatalogChapters,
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
  CatalogChapter,
  ChapterIssueRequest,
  GeneratedArchiveSummary,
  PortalSettingsInfo,
  SafePortalUser,
  TopicAssignment,
  WorkspaceDraftSummary,
} from "./types/portalAuth";
import { onAuthStateChanged, signOut } from "firebase/auth";
import { auth } from "./firebase";
import {
  deleteArchiveInDb,
  deleteWorkspaceDraftInDb,
  loadArchivePayloadFromDb,
  loadWorkspaceDraftPayloadFromDb,
  markArchiveSharedInDb,
  recordActivityLogInDb,
  saveArchiveAndCompleteAssignmentInDb,
  saveWorkspaceDraftInDb,
  subscribeActivityLogs,
  subscribeArchives,
  subscribeAssignments,
  subscribeCatalogChapters,
  subscribeIssueRequests,
  subscribeOwnUserProfile,
  subscribePortalSettings,
  subscribeTeamUsers,
  subscribeWorkspaceDrafts,
  syncSignedInUserProfile,
  updatePortalSettingsInDb,
} from "./services/firestorePortal";
import { AuthGate } from "./components/AuthGate";
import { AdminTeamPanel } from "./components/AdminTeamPanel";
import { ContributorPanel } from "./components/ContributorPanel";
import {
  hasSpecialQuestionFormatting,
  QuestionFormatPreview,
} from "./components/QuestionFormatPreview";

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

const CURRENT_BUILD_ID =
  typeof __APP_BUILD_ID__ !== "undefined" ? __APP_BUILD_ID__ : "dev";

export default function App() {
  // Live Build Version & Automatic Shared Portal Update Detection
  const [latestBuildId, setLatestBuildId] = useState<string | null>(null);
  const [updateAvailable, setUpdateAvailable] = useState<boolean>(false);
  const [updateBannerSnoozed, setUpdateBannerSnoozed] = useState<boolean>(false);
  const [checkingUpdate, setCheckingUpdate] = useState<boolean>(false);
  const [versionCheckNote, setVersionCheckNote] = useState<string | null>(null);

  const checkForPortalUpdate = useCallback(async (manual = false) => {
    if (manual) {
      setCheckingUpdate(true);
      setVersionCheckNote(null);
    }
    try {
      const resp = await fetch(`/api/app-version?t=${Date.now()}`, {
        cache: "no-store",
      });
      if (!resp.ok) return;
      const data = (await resp.json()) as {
        buildId?: string;
        builtAt?: string;
        mode?: string;
      };
      if (data.buildId) {
        setLatestBuildId(data.buildId);
      }
      const isNewProdBuild =
        data.mode === "production" &&
        CURRENT_BUILD_ID !== "dev" &&
        Boolean(data.buildId) &&
        data.buildId !== CURRENT_BUILD_ID;

      if (isNewProdBuild) {
        setUpdateAvailable(true);
        setUpdateBannerSnoozed(false);
        if (manual) {
          setVersionCheckNote(
            `New build ${data.buildId} is live! Click Refresh Now to load it.`
          );
        }
      } else if (manual) {
        setVersionCheckNote(
          data.mode === "production"
            ? `Up to date (${CURRENT_BUILD_ID}).`
            : `Running in live preview mode (${CURRENT_BUILD_ID}). Click Share in AI Studio to push changes to the Shared App URL.`
        );
      }
    } catch {
      if (manual) {
        setVersionCheckNote("Could not reach version endpoint right now.");
      }
    } finally {
      if (manual) {
        setCheckingUpdate(false);
      }
    }
  }, []);

  useEffect(() => {
    void checkForPortalUpdate(false);
    const interval = window.setInterval(() => {
      void checkForPortalUpdate(false);
    }, 60_000);
    const onFocusOrVisible = () => {
      if (document.visibilityState === "visible") {
        void checkForPortalUpdate(false);
      }
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [checkForPortalUpdate]);

  const handleReloadLatestBuild = () => {
    window.location.reload();
  };

  // Firebase Auth Session State
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<SafePortalUser | null>(null);
  const loggedInSessionUidRef = useRef<string | null>(null);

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
  const [workspaceDrafts, setWorkspaceDrafts] = useState<
    WorkspaceDraftSummary[]
  >([]);
  const [catalogChapters, setCatalogChapters] = useState<CatalogChapter[]>([]);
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
  const [isVerifyingKeys, setIsVerifyingKeys] = useState<boolean>(false);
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
      const fbUser = auth.currentUser;
      if (fbUser) {
        try {
          const idToken = await fbUser.getIdToken();
          headers.set("Authorization", `Bearer ${idToken}`);
        } catch {
          // token refresh failed
        }
      }
      return fetch(url, {
        cache: "no-store",
        ...init,
        headers,
      });
    },
    []
  );

  const fetchProviders = useCallback(async () => {
    if (!auth.currentUser) return;
    try {
      const provRes = await authFetch("/api/providers");
      if (provRes.ok) {
        const provData = (await provRes.json()) as ProviderStatus;
        setProviderStatus(provData);
      }
    } catch {
      // silent fetch fallback
    }
  }, [authFetch]);

  // Listen to Firebase Auth state & sync Firestore user profile
  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser) {
        loggedInSessionUidRef.current = null;
        setCurrentUser(null);
        setActiveAssignments([]);
        setCompletedAssignments([]);
        setIssueRequests([]);
        setAdminUsers([]);
        setAdminAssignments([]);
        setAdminActivityLogs([]);
        setWorkspaceDrafts([]);
        setGeneratedArchives([]);
        setTelegramItems([]);
        setAuthReady(true);
        return;
      }

      if (!fbUser.emailVerified) {
        setAuthError(
          "Please sign in with a verified Google account to access the portal."
        );
        await signOut(auth).catch(() => {});
        setAuthReady(true);
        return;
      }

      setAuthError(null);
      try {
        const profile = await syncSignedInUserProfile(fbUser);
        setCurrentUser(profile);
        setShareFeedback(null);
        setAccumulationNotice(null);

        if (loggedInSessionUidRef.current !== profile.id) {
          loggedInSessionUidRef.current = profile.id;
          if (profile.role === "contributor") {
            setQuestions([]);
            setSvgs({});
            setSelectedQid("");
            setSelectedSvgKey("");
            setSelectedPresetId("blank-workspace");
            setActiveTab("grid");
          } else {
            setActiveTab("team-admin");
          }
          void recordActivityLogInDb({
            user: profile,
            action: "login",
            summary: `${profile.displayName} signed in with Google`,
          }).catch(() => {});
        }
      } catch (err: unknown) {
        setAuthError(
          err instanceof Error
            ? err.message
            : "Could not load your portal profile from Firestore."
        );
      } finally {
        setAuthReady(true);
      }
    });

    return () => unsubscribe();
  }, []);

  // Track whether questions are currently loaded so live nextGlobalStartId updates
  // never shift startId out from under an in-progress question set
  const questionsCountRef = useRef(0);
  useEffect(() => {
    questionsCountRef.current = questions.length;
  }, [questions.length]);

  const selectedAssignmentIdRef = useRef<string>("");
  useEffect(() => {
    selectedAssignmentIdRef.current = selectedAssignmentId;
  }, [selectedAssignmentId]);

  // Real-Time Firestore Subscriptions (gated on authenticated user)
  useEffect(() => {
    if (!authReady || !currentUser?.id) return;
    const uid = currentUser.id;
    const adminMode = currentUser.role === "admin";
    const unsubs: Array<() => void> = [];

    unsubs.push(
      subscribePortalSettings((rules) => {
        setNextGlobalStartId(rules.nextGlobalStartId);
        if (adminMode) {
          setTargetSetSize(rules.targetSetSize);
          setCustomSetSizeInput(String(rules.targetSetSize));
          setLockSetSize(rules.lockSetSize);
        } else {
          setStartId((prev) =>
            questionsCountRef.current === 0 && prev === "Q001"
              ? rules.nextGlobalStartId
              : prev
          );
        }
      })
    );

    unsubs.push(
      subscribeAssignments(uid, adminMode, (allList) => {
        const actList = allList.filter((a) => a.status === "assigned");
        const doneList = allList.filter((a) => a.status === "completed");
        setAdminAssignments(allList);
        setActiveAssignments(actList);
        setCompletedAssignments(doneList);

        if (!adminMode) {
          if (actList.length > 0) {
            const currentId = selectedAssignmentIdRef.current;
            const stillValid = actList.find((a) => a.id === currentId);
            if (!stillValid) {
              // Only auto-select on first load or if the previously selected assignment was completed/deleted.
              // NEVER overwrite the operator's active topic or difficulty on background snapshot refreshes!
              const chosen = actList[0];
              selectedAssignmentIdRef.current = chosen.id;
              setSelectedAssignmentId(chosen.id);
              setTopic(chosen.topic);
              setDifficultyMode(chosen.difficultyMode);
              setLanguageMode(chosen.languageMode);
              setTargetSetSize(chosen.targetSetSize);
              setLockSetSize(true);
            }
          } else {
            selectedAssignmentIdRef.current = "";
            setSelectedAssignmentId("");
          }
        }
      })
    );

    unsubs.push(
      subscribeArchives(uid, adminMode, (archList) => {
        setGeneratedArchives(archList);
      })
    );

    unsubs.push(
      subscribeWorkspaceDrafts(uid, adminMode, (draftList) => {
        setWorkspaceDrafts(draftList);
      })
    );

    unsubs.push(
      subscribeIssueRequests(uid, adminMode, (reqList) => {
        setIssueRequests(reqList);
      })
    );

    unsubs.push(
      subscribeCatalogChapters((chaptersList) => {
        setDynamicCatalogChapters(chaptersList);
        setCatalogChapters(chaptersList);
      })
    );

    unsubs.push(
      subscribeOwnUserProfile(uid, (patch) => {
        setCurrentUser((prev) =>
          prev && prev.id === uid ? { ...prev, ...patch } : prev
        );
      })
    );

    if (adminMode) {
      unsubs.push(
        subscribeTeamUsers((usersList) => {
          setAdminUsers(usersList);
        })
      );
      unsubs.push(
        subscribeActivityLogs((logsList) => {
          setAdminActivityLogs(logsList);
        })
      );
    }

    void fetchProviders();

    return () => {
      for (const unsub of unsubs) {
        try {
          unsub();
        } catch {
          // ignore cleanup error
        }
      }
    };
  }, [authReady, currentUser?.id, currentUser?.role, fetchProviders]);

  const handleLogout = async () => {
    if (currentUser) {
      try {
        await recordActivityLogInDb({
          user: currentUser,
          action: "logout",
          summary: `${currentUser.displayName} signed out`,
        });
      } catch {
        // non-blocking
      }
    }
    loggedInSessionUidRef.current = null;
    try {
      await signOut(auth);
    } catch {
      // ignore
    }
  };

  const handleSelectContributorAssignment = (assignment: TopicAssignment) => {
    selectedAssignmentIdRef.current = assignment.id;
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

  const handleLoadArchiveToFix = async (
    archiveId: string,
    assignment: TopicAssignment
  ) => {
    handleSelectContributorAssignment(assignment);
    try {
      const payload = await loadArchivePayloadFromDb(archiveId);
      setQuestions(payload.questions);
      setSvgs(payload.svgs || {});
      setSelectedQid(payload.questions[0]?.Question_ID || startId);
      const firstSvg = Object.keys(payload.svgs || {})[0];
      if (firstSvg) setSelectedSvgKey(firstSvg);
      setActiveTab("grid");
      setAccumulationNotice(
        `Loaded your previous submission for "${assignment.topic}" (${payload.questions.length} Qs). Address Admin's feedback ("${
          assignment.reviewComment || "Revision requested"
        }") and click "Submit Work to Admin".`
      );
    } catch (err: unknown) {
      setExtractError(
        err instanceof Error
          ? err.message
          : "Could not load previous submission for editing."
      );
    }
  };

  // Auto-sync Contributor in-progress workspace work to Firestore so Admin sees live progress in AdminTeamPanel
  useEffect(() => {
    if (!currentUser || !isContributor || !selectedAssignmentId) return;
    if (questions.length === 0) return;
    const timer = setTimeout(() => {
      void saveWorkspaceDraftInDb({
        user: currentUser,
        assignmentId: selectedAssignmentId,
        topic,
        difficultyMode,
        targetSetSize,
        questions,
        svgs,
      }).catch(() => {
        // non-fatal live draft sync
      });
    }, 1500);
    return () => clearTimeout(timer);
  }, [
    currentUser,
    isContributor,
    selectedAssignmentId,
    topic,
    difficultyMode,
    targetSetSize,
    questions,
    svgs,
  ]);

  const handleUpdateAdminRules = async (updates: {
    targetSetSize?: number;
    lockSetSize?: boolean;
    nextGlobalStartId?: string;
    action?: "flush-accumulator" | "clear-accumulator";
    chatId?: string;
  }) => {
    if (!isAdmin || !currentUser) return;
    try {
      await updatePortalSettingsInDb(
        {
          targetSetSize: updates.targetSetSize,
          lockSetSize: updates.lockSetSize,
          nextGlobalStartId: updates.nextGlobalStartId,
        },
        currentUser.id
      );
      if (updates.targetSetSize !== undefined) {
        setTargetSetSize(updates.targetSetSize);
        setCustomSetSizeInput(String(updates.targetSetSize));
      }
      if (updates.lockSetSize !== undefined) {
        setLockSetSize(updates.lockSetSize);
      }
      if (updates.nextGlobalStartId !== undefined) {
        setNextGlobalStartId(updates.nextGlobalStartId);
      }
      void recordActivityLogInDb({
        user: currentUser,
        action: "rules_updated",
        summary: `Updated global portal rules`,
        details: [
          updates.targetSetSize !== undefined
            ? `Set size: ${updates.targetSetSize}`
            : "",
          updates.lockSetSize !== undefined
            ? `Lock: ${updates.lockSetSize ? "ON" : "OFF"}`
            : "",
          updates.nextGlobalStartId
            ? `Next ID: ${updates.nextGlobalStartId}`
            : "",
        ]
          .filter(Boolean)
          .join(" · "),
      }).catch(() => {});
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

  const selectedAssignmentObj = useMemo(
    () => activeAssignments.find((a) => a.id === selectedAssignmentId),
    [activeAssignments, selectedAssignmentId]
  );

  const currentCourse: string =
    (isContributor && selectedAssignmentObj?.course) ||
    getCourseForTopic(topic, catalogChapters);
  const currentSubject: ApprovedSubject =
    (isContributor && selectedAssignmentObj?.subject) ||
    getSubjectForTopic(topic, catalogChapters);
  const currentMathCode = getMathWorkOrderCode(
    topic,
    difficultyMode,
    catalogChapters
  );

  const workspaceCatalogGroups = useMemo(() => {
    const courses = getCatalogCourses(catalogChapters);
    const groups: Array<{
      label: string;
      course: string;
      subject: string;
      entries: ReturnType<typeof getCatalogChaptersFor>;
    }> = [];
    for (const c of courses) {
      for (const s of getCatalogSubjectsForCourse(c, catalogChapters)) {
        const entries = getCatalogChaptersFor(c, s, catalogChapters);
        if (entries.length > 0) {
          groups.push({
            label: `${c} · ${s} (${entries.length})`,
            course: c,
            subject: s,
            entries,
          });
        }
      }
    }
    return groups;
  }, [catalogChapters]);

  const workspaceSubjectsForCourse = useMemo(
    () => getCatalogSubjectsForCourse(currentCourse, catalogChapters),
    [currentCourse, catalogChapters]
  );

  const handleTopicChange = (newTopic: ApprovedTopic) => {
    const nextCourse = getCourseForTopic(newTopic, catalogChapters);
    const nextSubject = getSubjectForTopic(newTopic, catalogChapters);
    setTopic(newTopic);
    setQuestions((prev) =>
      prev.map((q) => ({
        ...q,
        Course: nextCourse,
        Subject: nextSubject,
        Topic: newTopic,
      }))
    );
  };

  const handleSwitchWorkspaceSubject = (nextSubject: ApprovedSubject) => {
    const nextEntries = getCatalogChaptersFor(
      currentCourse,
      nextSubject,
      catalogChapters
    );
    const nextList = nextEntries.map((e) => e.chapter);
    if (nextList.length > 0 && !nextList.includes(topic)) {
      handleTopicChange(nextList[0]);
    }
    if (isAdmin) {
      const recommended = getRecommendedSetSize(
        nextSubject,
        difficultyMode,
        20,
        nextEntries[0]
      );
      setTargetSetSize(recommended);
      setCustomSetSizeInput(String(recommended));
    }
  };

  const handleDifficultyModeChange = (newMode: DifficultyMode) => {
    setDifficultyMode(newMode);
    if (newMode === "Easy" || newMode === "Medium" || newMode === "Hard") {
      // Strictly align loaded rows with the operator's exact fixed difficulty selection
      setQuestions((prev) =>
        prev.map((q) => ({
          ...q,
          Difficulty: newMode,
        }))
      );
    }
    // For "Mixed 20/60/20", never auto-scramble existing rows — keep each row's difficulty as-is
    // so the operator stays in full control (and can edit individual rows in the Inspector).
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
      if (!currentUser) return;
      void recordActivityLogInDb({
        user: currentUser,
        ...payload,
      }).catch(() => {
        // non-blocking audit log
      });
    },
    [currentUser]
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
    downloadMode: boolean | "xlsx" | "zip" | "both" = true
  ) => {
    if (qList.length === 0 || !currentUser) return;
    setIsSavingArchive(true);
    setExtractError(null);
    try {
      // Ensure rows strictly match the operator's chosen topic, fixed difficulty (if Easy/Medium/Hard), and sequential IDs
      const isFixedDiff =
        setDiffMode === "Easy" ||
        setDiffMode === "Medium" ||
        setDiffMode === "Hard";
      const normalized = resequenceDataset(
        qList.map((q) => ({
          ...q,
          Course: q.Course || currentCourse,
          Subject: q.Subject || currentSubject,
          Topic: setTopicName,
          Difficulty: isFixedDiff ? setDiffMode : q.Difficulty,
        })),
        svgMap,
        startId || nextGlobalStartId || "Q001"
      );

      const saved = await saveArchiveAndCompleteAssignmentInDb({
        user: currentUser,
        questions: normalized.questions,
        svgs: normalized.svgs,
        topic: setTopicName,
        difficultyMode: setDiffMode,
        assignmentId: isContributor
          ? selectedAssignmentId || undefined
          : undefined,
        shareWithAdmin: true,
      });

      const wantXlsx =
        downloadMode === true ||
        downloadMode === "both" ||
        downloadMode === "xlsx";
      const wantZip =
        downloadMode === true ||
        downloadMode === "both" ||
        downloadMode === "zip";

      if (wantXlsx) {
        downloadExcelWorkbook(
          normalized.questions,
          setTopicName,
          setDiffMode,
          diagramFormat,
          saved.archive.startId
        );
      }
      if (wantZip) {
        setIsZipping(true);
        try {
          await downloadImagesZip(
            normalized.svgs,
            diagramFormat,
            saved.archive.zipFilename
          );
        } finally {
          setIsZipping(false);
        }
      }

      if (saved.nextStartId) {
        setNextGlobalStartId(saved.nextStartId);
        setStartId(saved.nextStartId);
      }

      logClientActivity({
        action: "archive_created",
        chapter: setTopicName,
        summary: `Saved & shared bundle ${saved.archive.xlsxFilename} (${saved.archive.uniqueQuestionCount} Qs, ${saved.archive.svgCount} SVGs)`,
        details: `${saved.archive.startId}–${saved.archive.endId} · ${setDiffMode}`,
      });

      if (saved.completedAssignmentTopic) {
        logClientActivity({
          action: "chapter_completed",
          chapter: saved.completedAssignmentTopic,
          summary: `Submitted assigned chapter "${saved.completedAssignmentTopic}" for Admin review (${saved.archive.startId}–${saved.archive.endId})`,
        });
        setQuestions([]);
        setSvgs({});
        setSelectedQid("");
        setStudioAccumulating(false);
        setAccumulationNotice(
          `Submitted "${saved.completedAssignmentTopic}" (${saved.archive.uniqueQuestionCount} Qs) to Admin for review! It has been removed from your active queue and will show as Approved once Admin approves it (or return with Admin's comment if revisions are needed).`
        );
      }

      return {
        ok: true,
        completedAssignment: saved.completedAssignmentTopic
          ? { topic: saved.completedAssignmentTopic }
          : undefined,
        archive: saved.archive,
        nextStartId: saved.nextStartId,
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
      const arch = generatedArchives.find((a) => a.id === archiveId);
      await markArchiveSharedInDb(archiveId);
      logClientActivity({
        action: "archive_shared",
        chapter: arch?.topic,
        summary: `Shared bundle "${arch?.xlsxFilename || archiveId}" with Admin`,
      });
      setShareFeedback(
        "Shared with Admin in Web Portal! Both .xlsx and .zip are ready to download."
      );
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
      const arch = generatedArchives.find((a) => a.id === archiveId);
      if (!arch) return;
      const payload = await loadArchivePayloadFromDb(archiveId);

      if (mode === "load") {
        setTopic(arch.topic);
        setDifficultyMode(arch.difficultyMode);
        setStartId(arch.startId);
        setQuestions(payload.questions);
        setSvgs(payload.svgs || {});
        setSelectedQid(payload.questions[0]?.Question_ID || arch.startId);
        const firstSvg = Object.keys(payload.svgs || {})[0];
        if (firstSvg) setSelectedSvgKey(firstSvg);
        setSelectedPresetId("custom");
        setStudioAccumulating(false);
        setAccumulationNotice(null);
        setActiveTab("grid");
        return;
      }

      if (mode === "xlsx" || mode === "both") {
        downloadExcelWorkbook(
          payload.questions,
          arch.topic,
          arch.difficultyMode,
          diagramFormat,
          arch.startId
        );
      }
      if (mode === "zip" || mode === "both") {
        setIsZipping(true);
        try {
          await downloadImagesZip(
            payload.svgs || {},
            diagramFormat,
            arch.zipFilename
          );
        } finally {
          setIsZipping(false);
        }
      }

      logClientActivity({
        action: "archive_downloaded",
        chapter: arch.topic,
        summary: `Downloaded ${mode.toUpperCase()} for ${arch.baseName}`,
      });
    } catch (err: unknown) {
      setExtractError(
        err instanceof Error ? err.message : "Could not load archived bundle."
      );
    }
  };

  const handleDeleteArchive = async (archiveId: string) => {
    try {
      const arch = generatedArchives.find((a) => a.id === archiveId);
      await deleteArchiveInDb(archiveId);
      logClientActivity({
        action: "archive_deleted",
        chapter: arch?.topic,
        summary: `Deleted archived bundle "${arch?.baseName || archiveId}"`,
      });
    } catch (err: unknown) {
      setExtractError(
        err instanceof Error ? err.message : "Could not delete archived set."
      );
    }
  };

  const handleInspectWorkspaceDraft = async (draftId: string) => {
    try {
      const loaded = await loadWorkspaceDraftPayloadFromDb(draftId);
      if (!loaded) return;
      const { draft, questions: draftQs, svgs: draftSvgs } = loaded;
      setTopic(draft.topic);
      setDifficultyMode(draft.difficultyMode);
      setStartId(draft.startId);
      setQuestions(draftQs || []);
      setSvgs(draftSvgs || {});
      setSelectedQid(draftQs?.[0]?.Question_ID || draft.startId);
      const firstSvg = Object.keys(draftSvgs || {})[0];
      if (firstSvg) setSelectedSvgKey(firstSvg);
      setSelectedPresetId("custom");
      setStudioAccumulating(false);
      setAccumulationNotice(
        `Inspecting in-progress workspace draft by ${draft.displayName} (@${draft.username}) for "${draft.topic}" (${draft.uniqueQuestionCount}/${draft.targetSetSize} Qs).`
      );
      setActiveTab("grid");
    } catch (err: unknown) {
      setExtractError(
        err instanceof Error ? err.message : "Could not inspect workspace draft."
      );
    }
  };

  const handleDeleteWorkspaceDraft = async (draftId: string) => {
    try {
      await deleteWorkspaceDraftInDb(draftId);
    } catch (err: unknown) {
      setExtractError(
        err instanceof Error ? err.message : "Could not delete workspace draft."
      );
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
    const targetTopic: ApprovedTopic =
      override?.topic ??
      (isContributor && selectedAssignmentObj
        ? selectedAssignmentObj.topic
        : topic);
    const targetDiff: DifficultyMode =
      override?.difficultyMode ?? difficultyMode;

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

    if (isContributor && (activeAssignments.length === 0 || !selectedAssignmentObj)) {
      setExtractError(
        "No active chapter selected in your queue. Select or add a chapter in your panel above first."
      );
      return;
    }

    if (!targetTopic || targetTopic.trim().length < 2) {
      setExtractError(
        "Please select a chapter/topic before running question extraction."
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
      const expectedQuestionCount = isAppendingToPartial
        ? Math.max(1, targetSetSize - uniqueCount)
        : targetSetSize;
      const resolvedCourseForExtract =
        (isContributor && selectedAssignmentObj?.course) ||
        getCourseForTopic(targetTopic, catalogChapters);
      const resolvedSubjectForExtract =
        (isContributor && selectedAssignmentObj?.subject) ||
        getSubjectForTopic(targetTopic, catalogChapters);

      const res = await authFetch("/api/extract-questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          files: targetFiles.length > 0 ? targetFiles : undefined,
          rawText: targetText || undefined,
          course: resolvedCourseForExtract,
          subject: resolvedSubjectForExtract,
          topic: targetTopic,
          autoDetectTopic: false,
          difficultyMode: targetDiff,
          languageMode,
          startId: isAppendingToPartial ? effectiveStartId : nextGlobalStartId,
          expectedCount: expectedQuestionCount,
          provider: aiProvider,
        }),
      });
      const data = await res.json();
      if (!res.ok || data.error) {
        throw new Error(data.error || "Extraction failed");
      }

      // STRICT LOCK: Always preserve the operator's exact chapter & difficulty — NEVER drift!
      const resolvedTopic: ApprovedTopic = targetTopic;
      const isFixedTargetDiff =
        targetDiff === "Easy" ||
        targetDiff === "Medium" ||
        targetDiff === "Hard";
      setTopic(resolvedTopic);

      if (data.usedProvider) {
        setLastUsedProvider(
          data.usedProvider === "openai" ? "OpenAI (GPT-4o)" : "Gemini"
        );
      }

      const extractedRows: QuestionRow[] = (data.questions || []).map(
        (item: Partial<QuestionRow>, index: number) => {
          const fallbackId = `Q${String(index + 1).padStart(3, "0")}`;
          const diff: DifficultyLevel = isFixedTargetDiff
            ? targetDiff
            : item.Difficulty === "Easy" ||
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
            Course: resolvedCourseForExtract,
            Subject: resolvedSubjectForExtract,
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
            auditWarning: item.auditWarning || undefined,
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

        const addedUnique = getStartAndEndIds(
          reseqNew.questions,
          effectiveStartId
        ).uniqueCount;
        logClientActivity({
          action: "questions_extracted",
          chapter: resolvedTopic,
          summary: `Extracted ${addedUnique} question(s) & ${Object.keys(reseqNew.svgs).length} SVG(s) via ${(
            data.usedProvider || aiProvider
          ).toUpperCase()}`,
          details:
            targetFiles.length > 0
              ? `Files: ${targetFiles
                  .map((f) => f.name)
                  .slice(0, 3)
                  .join(", ")}`
              : "Pasted text",
        });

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
            .map((q) => ({
              ...q,
              Course: resolvedCourseForExtract,
              Subject: resolvedSubjectForExtract,
              Topic: resolvedTopic,
              Difficulty: isFixedTargetDiff ? targetDiff : q.Difficulty,
            }));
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
      } else {
        setExtractError(
          "No questions could be read from the uploaded file. Please ensure the PDF or image is clear, readable, and not password-protected."
        );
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
      await fetchProviders();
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
      await fetchProviders();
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
      await fetchProviders();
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
          summaryText: `JEE Main ${currentSubject} (${topic} · ${difficultyMode} · ${actualStartId}-${actualEndId}): ${uniqueCount} verified MCQs + ${Object.keys(svgs).length} diagrams.`,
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
          questionContext: `Subject: ${currentSubject} · Topic: ${topic}`,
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
        logClientActivity({
          action: "svg_generated",
          chapter: topic,
          summary: `Generated standalone SVG "${cleanName}"`,
        });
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
      Course: currentCourse,
      Subject: currentSubject,
      Sub_Subject: "",
      Topic: topic,
      Difficulty: defaultDiff,
      Language: "en",
      Question: `Enter ${currentCourse} ${currentSubject} question stem...`,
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

  const handleVerifyQuestionKeys = async () => {
    if (questions.length === 0 || isVerifyingKeys || isExtracting) return;
    setIsVerifyingKeys(true);
    setExtractError(null);
    setAccumulationNotice(
      `Auditing ${uniqueCount} question(s) from first principles (verifying answer keys, formulas & LaTeX)...`
    );
    try {
      const res = await authFetch("/api/verify-questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          questions,
          course: currentCourse,
          subject: currentSubject,
          provider: aiProvider,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Answer-key audit failed");
      }
      if (Array.isArray(data.questions) && data.questions.length > 0) {
        const verifiedMap = new Map<string, Partial<QuestionRow>>();
        for (const item of data.questions as Array<Partial<QuestionRow>>) {
          if (item.Question_ID) {
            verifiedMap.set(`${item.Question_ID}::${item.Language || "en"}`, item);
          }
        }
        // Strictly preserve Course, Subject, Topic, Difficulty, and Question_ID while applying verified keys & clean LaTeX
        setQuestions((prev) =>
          prev.map((row) => {
            const matched = verifiedMap.get(`${row.Question_ID}::${row.Language}`);
            if (!matched) return row;
            const validAns: "A" | "B" | "C" | "D" =
              matched.Correct_Ans === "A" ||
              matched.Correct_Ans === "B" ||
              matched.Correct_Ans === "C" ||
              matched.Correct_Ans === "D"
                ? matched.Correct_Ans
                : row.Correct_Ans;
            return {
              ...row,
              Question: matched.Question || row.Question,
              Option_A: (matched.Option_A || row.Option_A).slice(0, 190),
              Option_B: (matched.Option_B || row.Option_B).slice(0, 190),
              Option_C: (matched.Option_C || row.Option_C).slice(0, 190),
              Option_D: (matched.Option_D || row.Option_D).slice(0, 190),
              Correct_Ans: validAns,
              Explanation: matched.Explanation || row.Explanation,
              formulaNote: matched.formulaNote || row.formulaNote,
              auditWarning: matched.auditWarning || undefined,
            };
          })
        );
      }
      const updatedCount = Number(data.updatedKeysCount || 0);
      const flaggedCount = Number(data.flaggedCount || 0);
      setAccumulationNotice(
        `Answer-key audit complete (${(data.usedProvider || aiProvider).toUpperCase()}): ${updatedCount} answer key(s) corrected · ${flaggedCount} source-option alert(s) flagged.`
      );
    } catch (err: unknown) {
      setExtractError(
        err instanceof Error ? err.message : "Failed to verify answer keys"
      );
      setAccumulationNotice(null);
    } finally {
      setIsVerifyingKeys(false);
    }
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
        Loading JEE Main Ingestion Portal...
      </div>
    );
  }

  if (!currentUser) {
    return <AuthGate authError={authError} />;
  }

  const pendingIssueCount = issueRequests.filter(
    (r) => r.status === "pending"
  ).length;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Non-Destructive Live Update Banner when Shared Portal is Republished */}
      {updateAvailable && !updateBannerSnoozed && (
        <div className="bg-amber-50 border-b border-amber-200 px-6 py-2.5 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-3 z-40">
          <div className="flex flex-wrap items-center gap-2">
            <RefreshCw className="w-3.5 h-3.5 text-amber-700 shrink-0" />
            <span>
              <strong>New portal version available</strong>
              {latestBuildId ? (
                <span className="font-mono ml-1 text-amber-800">
                  ({latestBuildId})
                </span>
              ) : null}
              {" — "}Refresh to load the latest chapters, validation rules, and
              submission controls.
            </span>
            {questions.length > 0 && (
              <span className="font-semibold text-amber-900">
                Note: You have {questions.length} unsubmitted question
                {questions.length === 1 ? "" : "s"} in your grid—submit first or
                refresh when ready.
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleReloadLatestBuild}
              className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Refresh Now</span>
            </button>
            <button
              type="button"
              onClick={() => setUpdateBannerSnoozed(true)}
              className="px-2 py-1 text-xs font-medium text-amber-800 hover:text-amber-950 cursor-pointer"
            >
              Later
            </button>
          </div>
        </div>
      )}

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
            JEE Main Ingestion Portal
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
                void fetchProviders();
              }}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === "team-admin"
                  ? "border-slate-900 text-slate-900 font-semibold"
                  : "border-transparent hover:text-slate-900"
              }`}
            >
              Team &amp; Chapters
              {pendingIssueCount > 0 ? ` (${pendingIssueCount}!)` : ""}
              {generatedArchives.length > 0
                ? ` · ${generatedArchives.length} Files`
                : ""}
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
        {/* ADMIN TEAM, CHAPTER ASSIGNMENT, SHARED WORK, ISSUE REQUESTS & LIVE ACTIVITY LOG TAB */}
        {isAdmin && activeTab === "team-admin" && (
          <AdminTeamPanel
            currentUser={currentUser}
            users={adminUsers}
            assignments={adminAssignments}
            issueRequests={issueRequests}
            activityLogs={adminActivityLogs}
            archives={generatedArchives}
            workspaceDrafts={workspaceDrafts}
            catalogChapters={catalogChapters}
            defaultTargetSetSize={targetSetSize}
            currentBuildId={CURRENT_BUILD_ID}
            latestBuildId={latestBuildId}
            updateAvailable={updateAvailable}
            checkingUpdate={checkingUpdate}
            versionCheckNote={versionCheckNote}
            onCheckForUpdate={() => checkForPortalUpdate(true)}
            onReloadApp={handleReloadLatestBuild}
            onDownloadArchive={handleDownloadArchivedFile}
            onDeleteArchive={handleDeleteArchive}
            onInspectDraft={handleInspectWorkspaceDraft}
            onDeleteDraft={handleDeleteWorkspaceDraft}
          />
        )}

        {/* CONTRIBUTOR ASSIGNED CHAPTERS, CREATE CHAPTER & CHAPTER ISSUE REQUESTS */}
        {isContributor && (
          <ContributorPanel
            user={currentUser}
            activeAssignments={activeAssignments}
            completedAssignments={completedAssignments}
            issueRequests={issueRequests}
            catalogChapters={catalogChapters}
            selectedAssignmentId={selectedAssignmentId}
            defaultTargetSetSize={targetSetSize}
            onSelectAssignment={handleSelectContributorAssignment}
            onLoadArchiveToFix={handleLoadArchiveToFix}
            onAssignmentDeleted={(deletedId) => {
              if (deletedId === selectedAssignmentId) {
                setQuestions([]);
                setSvgs({});
                setSelectedQid("");
                setStudioAccumulating(false);
                setAccumulationNotice(null);
              }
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
                  ? `Assigned ${currentCourse} · ${currentSubject} Workspace · ${
                      activeAssignments.length > 0
                        ? `${currentMathCode ? `[${currentMathCode}] ` : ""}${topic}`
                        : "Awaiting Assignment"
                    }`
                  : `Universal ${currentCourse} ${currentSubject} PDF/Image → 21-Column Excel & Matching Diagram ZIP Pipeline`}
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
              {isContributor && (
                <button
                  type="button"
                  onClick={() => {
                    if (isBlockedByFixedCount) return;
                    void handleSaveToArchiveAndAdvance(
                      questions,
                      svgs,
                      topic,
                      difficultyMode,
                      false
                    );
                  }}
                  disabled={
                    isZipping ||
                    isSavingArchive ||
                    questions.length === 0 ||
                    isBlockedByFixedCount
                  }
                  title={
                    isBlockedByFixedCount
                      ? `Upload ${remainingQuestionsNeeded} more question(s) to reach the fixed ${targetSetSize}-question target before submitting`
                      : "Submit this completed chapter directly to Admin for review & approval"
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>
                    {isSavingArchive
                      ? "Submitting..."
                      : isBlockedByFixedCount
                      ? `Submit Locked (${uniqueCount}/${targetSetSize} Qs)`
                      : "Submit Work to Admin"}
                  </span>
                </button>
              )}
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
                    ? `Upload ${remainingQuestionsNeeded} more question(s) to reach the fixed ${targetSetSize}-question target before sharing with Admin`
                    : "Save to Portal Archive, download matching .xlsx + .zip, and share directly to the Admin Panel"
                }
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white disabled:opacity-40 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  isContributor
                    ? "bg-slate-900 hover:bg-slate-800"
                    : "bg-emerald-700 hover:bg-emerald-800"
                }`}
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>
                  {isZipping || isSavingArchive
                    ? "Saving & Sharing..."
                    : isBlockedByFixedCount
                    ? `Locked (${uniqueCount}/${targetSetSize} Qs)`
                    : isContributor
                    ? "Submit & Download (.xlsx + .zip)"
                    : "Save, Download & Share to Admin (.xlsx + .zip)"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (isBlockedByFixedCount) return;
                  if (isContributor) {
                    void handleSaveToArchiveAndAdvance(
                      questions,
                      svgs,
                      topic,
                      difficultyMode,
                      "xlsx"
                    );
                    return;
                  }
                  downloadExcelWorkbook(
                    questions,
                    topic,
                    difficultyMode,
                    diagramFormat,
                    startId
                  );
                }}
                disabled={
                  questions.length === 0 ||
                  isBlockedByFixedCount ||
                  isSavingArchive
                }
                title={
                  isBlockedByFixedCount
                    ? `Locked until all ${targetSetSize} assigned questions are uploaded (${remainingQuestionsNeeded} more needed)`
                    : isContributor
                    ? `Save, share to Admin, and download ${dynamicXlsxFilename}`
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
                  if (isContributor) {
                    void handleSaveToArchiveAndAdvance(
                      questions,
                      svgs,
                      topic,
                      difficultyMode,
                      "zip"
                    );
                    return;
                  }
                  void downloadImagesZip(
                    svgs,
                    diagramFormat,
                    dynamicZipFilename
                  );
                }}
                disabled={
                  questions.length === 0 ||
                  isBlockedByFixedCount ||
                  isSavingArchive
                }
                title={
                  isBlockedByFixedCount
                    ? `Locked until all ${targetSetSize} assigned questions are uploaded (${remainingQuestionsNeeded} more needed)`
                    : isContributor
                    ? `Save, share to Admin, and download ${dynamicZipFilename}`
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
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-slate-600 truncate">
                  1.{" "}
                  {isContributor
                    ? `Assigned ${currentSubject} Chapter`
                    : `${currentCourse} › ${currentSubject}`}
                </label>
                {!isContributor && workspaceSubjectsForCourse.length > 1 && (
                  <div className="inline-flex rounded border border-slate-200 bg-slate-50 p-0.5 text-[10px] shrink-0">
                    {workspaceSubjectsForCourse.slice(0, 3).map((subj) => (
                      <button
                        key={subj}
                        type="button"
                        onClick={() => handleSwitchWorkspaceSubject(subj)}
                        className={`px-1.5 py-0.5 rounded font-semibold cursor-pointer ${
                          currentSubject === subj
                            ? subj === "Mathematics"
                              ? "bg-indigo-700 text-white"
                              : "bg-slate-900 text-white"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {subj.length > 7 ? subj.slice(0, 4) : subj}
                      </button>
                    ))}
                  </div>
                )}
              </div>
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
                    activeAssignments.map((a) => {
                      const code = getMathWorkOrderCode(
                        a.topic,
                        a.difficultyMode,
                        catalogChapters
                      );
                      return (
                        <option key={a.id} value={a.id}>
                          {code ? `[${code}] ` : ""}
                          {a.topic} ({a.difficultyMode} · {a.targetSetSize} Qs)
                        </option>
                      );
                    })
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
                  {workspaceCatalogGroups.map((g) => (
                    <optgroup key={g.label} label={g.label}>
                      {g.entries.map((entry, idx) => {
                        const code = getMathWorkOrderCode(
                          entry.chapter,
                          difficultyMode,
                          catalogChapters
                        );
                        return (
                          <option key={entry.id} value={entry.chapter}>
                            {code ? `[${code}] ` : `${idx + 1}. `}
                            {entry.chapter}
                          </option>
                        );
                      })}
                    </optgroup>
                  ))}
                </select>
              )}
            </div>

            <div className="flex flex-col gap-1.5">
              <label className="text-xs font-medium text-slate-600">
                2. Target Difficulty Mode (Strict)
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
                    onClick={() => handleDifficultyModeChange(mode)}
                    title={`Strictly tag generated questions as ${mode}`}
                    className={`flex-1 px-2 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
                    Upload Any {currentSubject} PDF / Image(s) → Auto-Solve,
                    Sequence (
                    {studioAccumulating
                      ? `Continuing at ${getNextSequentialId(actualEndId)}`
                      : `${startId}+`}
                    ) &amp; Build Matching .xlsx + .zip
                  </h2>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-0.5">
                    <span>
                      Strict Target: <strong>{currentCourse} › {currentSubject} › {topic}</strong> · Difficulty:{" "}
                      <strong>{difficultyMode}</strong> (locked — chapter &amp; difficulty will never auto-change)
                      {enforceFixedCount
                        ? ` · Fixed ${targetSetSize}-Q Rule`
                        : ""}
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
                        ? "Scanning All Pages & Diagrams..."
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
                    : `Or paste raw ${currentSubject} MCQ text / OCR (or Ctrl+V a question screenshot directly) to auto-convert into 21-column rows + standalone SVGs...`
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
                      onClick={() => void handleVerifyQuestionKeys()}
                      disabled={
                        questions.length === 0 || isVerifyingKeys || isExtracting
                      }
                      title="Independently re-solve every question from first principles, fix wrong answer keys, clean rough explanations, and flag broken options"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold text-indigo-800 bg-indigo-50 border border-indigo-200 hover:bg-indigo-100 disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <CheckCircle2
                        className={`w-3.5 h-3.5 ${
                          isVerifyingKeys ? "animate-pulse" : ""
                        }`}
                      />
                      <span>
                        {isVerifyingKeys ? "Verifying Keys..." : "Audit & Verify Keys"}
                      </span>
                    </button>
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
                                <span className="inline-flex items-center gap-1">
                                  <span>{q.Correct_Ans}</span>
                                  {q.auditWarning && (
                                    <span title={q.auditWarning}>
                                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                                    </span>
                                  )}
                                </span>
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

                  {activeQuestion.auditWarning && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 flex items-start justify-between gap-2 text-xs text-amber-950">
                      <div className="flex items-start gap-2">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-semibold text-amber-900">
                            Answer-Key / Source Audit Alert
                          </div>
                          <p className="text-[11px] leading-relaxed mt-0.5">
                            {activeQuestion.auditWarning}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setQuestions((prev) =>
                            prev.map((q) =>
                              q.Question_ID === activeQuestion.Question_ID
                                ? { ...q, auditWarning: undefined }
                                : q
                            )
                          )
                        }
                        className="text-[11px] text-amber-700 hover:text-amber-950 underline shrink-0 cursor-pointer"
                      >
                        Dismiss
                      </button>
                    </div>
                  )}

                  <div className="flex flex-col gap-1.5">
                    <label className="text-xs font-medium text-slate-600">
                      Col H: Question Stem
                    </label>
                    <textarea
                      rows={
                        hasSpecialQuestionFormatting(activeQuestion.Question)
                          ? 6
                          : 3
                      }
                      value={activeQuestion.Question}
                      onChange={(e) =>
                        handleUpdateQuestionField(
                          activeQuestion.Question_ID,
                          activeQuestion.Language,
                          "Question",
                          e.target.value
                        )
                      }
                      className="px-3 py-2 text-xs font-mono leading-relaxed bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                    />
                    {(hasSpecialQuestionFormatting(activeQuestion.Question) ||
                      hasSpecialQuestionFormatting(activeQuestion.Option_A) ||
                      hasSpecialQuestionFormatting(activeQuestion.Option_B) ||
                      hasSpecialQuestionFormatting(activeQuestion.Option_C) ||
                      hasSpecialQuestionFormatting(activeQuestion.Option_D) ||
                      hasSpecialQuestionFormatting(
                        activeQuestion.Explanation
                      )) && (
                      <QuestionFormatPreview
                        text={activeQuestion.Question}
                        options={{
                          A: activeQuestion.Option_A,
                          B: activeQuestion.Option_B,
                          C: activeQuestion.Option_C,
                          D: activeQuestion.Option_D,
                        }}
                        correctAns={activeQuestion.Correct_Ans}
                        explanation={activeQuestion.Explanation}
                      />
                    )}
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

      {/* Subtle Build Version Footer for Screenshot Diagnostics */}
      <footer className="max-w-[1440px] w-full mx-auto px-6 pb-5 pt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-slate-400">
        <span>JEE Main Ingestion Portal · Build {CURRENT_BUILD_ID}</span>
        {updateAvailable && (
          <button
            type="button"
            onClick={handleReloadLatestBuild}
            className="text-amber-700 hover:underline font-semibold cursor-pointer"
          >
            Update ready ({latestBuildId}) — Refresh Now
          </button>
        )}
      </footer>
    </div>
  );
}
