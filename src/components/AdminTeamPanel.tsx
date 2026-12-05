import React, { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FolderArchive,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import {
  ApprovedSubject,
  ApprovedTopic,
  DifficultyMode,
  LanguageMode,
  MATHEMATICS_TOPICS,
  PHYSICS_TOPICS,
  getCatalogChaptersFor,
  getCatalogCourses,
  getCatalogSubjectsForCourse,
  getMathWorkOrderCode,
  getRecommendedSetSize,
  getSubjectForTopic,
} from "../data/physicsPresets";
import {
  ActivityLogAction,
  ActivityLogEntry,
  CatalogChapter,
  ChapterIssueRequest,
  GeneratedArchiveSummary,
  SafePortalUser,
  TopicAssignment,
  WorkspaceDraftSummary,
} from "../types/portalAuth";
import {
  clearActivityLogsInDb,
  createBulkAssignmentsInDb,
  deleteAssignmentInDb,
  deleteTeamUserInDb,
  promoteUserToAdminInDb,
  recordActivityLogInDb,
  reopenAssignmentInDb,
  resolveIssueRequestInDb,
} from "../services/firestorePortal";
import { CatalogManagerCard } from "./CatalogManagerCard";
import { AdminWorkReviewPayoutCard } from "./AdminWorkReviewPayoutCard";

interface AdminTeamPanelProps {
  currentUser: SafePortalUser;
  users: SafePortalUser[];
  assignments: TopicAssignment[];
  issueRequests: ChapterIssueRequest[];
  activityLogs: ActivityLogEntry[];
  archives: GeneratedArchiveSummary[];
  workspaceDrafts: WorkspaceDraftSummary[];
  catalogChapters: CatalogChapter[];
  defaultTargetSetSize: number;
  currentBuildId?: string;
  latestBuildId?: string | null;
  updateAvailable?: boolean;
  checkingUpdate?: boolean;
  versionCheckNote?: string | null;
  onCheckForUpdate?: () => Promise<void> | void;
  onReloadApp?: () => void;
  onRefreshAdminData?: () => Promise<void> | void;
  onDownloadArchive: (
    archiveId: string,
    mode: "xlsx" | "zip" | "both" | "load"
  ) => Promise<void> | void;
  onDeleteArchive: (archiveId: string) => Promise<void> | void;
  onInspectDraft: (draftId: string) => Promise<void> | void;
  onDeleteDraft: (draftId: string) => Promise<void> | void;
}

const ACTION_META: Record<
  ActivityLogAction,
  { label: string; category: string; badgeClass: string }
> = {
  login: {
    label: "Sign In",
    category: "auth",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
  },
  logout: {
    label: "Sign Out",
    category: "auth",
    badgeClass: "bg-slate-100 text-slate-600 border-slate-200",
  },
  user_created: {
    label: "User Created",
    category: "auth",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  user_updated: {
    label: "User Updated",
    category: "auth",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
  },
  user_deleted: {
    label: "User Deleted",
    category: "deletions",
    badgeClass: "bg-red-50 text-red-700 border-red-200",
  },
  chapter_assigned: {
    label: "Chapter Added",
    category: "chapters",
    badgeClass: "bg-indigo-50 text-indigo-800 border-indigo-200",
  },
  chapter_bulk_assigned: {
    label: "Bulk Assigned",
    category: "chapters",
    badgeClass: "bg-indigo-50 text-indigo-800 border-indigo-200",
  },
  chapter_deleted: {
    label: "Chapter Deleted",
    category: "deletions",
    badgeClass: "bg-red-50 text-red-700 border-red-200",
  },
  chapter_reopened: {
    label: "Chapter Reopened",
    category: "chapters",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
  },
  chapter_completed: {
    label: "Chapter Done",
    category: "chapters",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  file_pasted: {
    label: "Image Pasted",
    category: "extractions",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
  },
  file_uploaded: {
    label: "File Uploaded",
    category: "extractions",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
  },
  file_removed: {
    label: "File Removed",
    category: "deletions",
    badgeClass: "bg-red-50 text-red-700 border-red-200",
  },
  questions_extracted: {
    label: "Extracted",
    category: "extractions",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
  },
  question_deleted: {
    label: "Question Deleted",
    category: "deletions",
    badgeClass: "bg-red-50 text-red-700 border-red-200",
  },
  svg_generated: {
    label: "SVG Generated",
    category: "extractions",
    badgeClass: "bg-sky-50 text-sky-800 border-sky-200",
  },
  archive_created: {
    label: "Bundle Created",
    category: "archives",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  archive_downloaded: {
    label: "Downloaded",
    category: "archives",
    badgeClass: "bg-teal-50 text-teal-800 border-teal-200",
  },
  archive_shared: {
    label: "Shared",
    category: "archives",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  archive_deleted: {
    label: "Archive Deleted",
    category: "deletions",
    badgeClass: "bg-red-50 text-red-700 border-red-200",
  },
  issue_reported: {
    label: "Issue Reported",
    category: "chapters",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-200",
  },
  issue_resolved: {
    label: "Issue Resolved",
    category: "chapters",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  rules_updated: {
    label: "Rules Updated",
    category: "auth",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
  },
  catalog_updated: {
    label: "Catalog Updated",
    category: "chapters",
    badgeClass: "bg-indigo-50 text-indigo-800 border-indigo-200",
  },
  work_approved: {
    label: "Work Approved",
    category: "chapters",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-200",
  },
  work_rejected: {
    label: "Work Rejected",
    category: "chapters",
    badgeClass: "bg-red-50 text-red-700 border-red-200",
  },
  payout_updated: {
    label: "Payout Updated",
    category: "auth",
    badgeClass: "bg-teal-50 text-teal-800 border-teal-200",
  },
};

export const AdminTeamPanel: React.FC<AdminTeamPanelProps> = ({
  currentUser,
  users,
  assignments,
  issueRequests,
  activityLogs,
  archives,
  workspaceDrafts,
  catalogChapters,
  defaultTargetSetSize,
  currentBuildId,
  latestBuildId,
  updateAvailable,
  checkingUpdate,
  versionCheckNote,
  onCheckForUpdate,
  onReloadApp,
  onRefreshAdminData,
  onDownloadArchive,
  onDeleteArchive,
  onInspectDraft,
  onDeleteDraft,
}) => {
  const contributors = users.filter((u) => u.role === "contributor");
  const admins = users.filter((u) => u.role === "admin");

  // Shared Contributor Work & Generated Files filter state
  const [archiveSearch, setArchiveSearch] = useState("");
  const [archiveUserFilter, setArchiveUserFilter] = useState<string>("__ALL__");
  const [archiveViewMode, setArchiveViewMode] = useState<"all" | "shared">(
    "all"
  );

  const uniqueArchiveAuthors = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of users) {
      map.set(u.username, `${u.displayName} (@${u.username})`);
    }
    for (const arch of archives) {
      if (arch.createdByUsername && !map.has(arch.createdByUsername)) {
        map.set(
          arch.createdByUsername,
          `${arch.createdByName || arch.createdByUsername} (@${arch.createdByUsername})`
        );
      }
    }
    return Array.from(map.entries());
  }, [users, archives]);

  const sharedArchivesCount = useMemo(
    () => archives.filter((a) => a.sharedWithAdmin).length,
    [archives]
  );

  const filteredArchives = useMemo(() => {
    const q = archiveSearch.trim().toLowerCase();
    return archives.filter((arch) => {
      if (archiveViewMode === "shared" && !arch.sharedWithAdmin) {
        return false;
      }
      if (
        archiveUserFilter !== "__ALL__" &&
        (arch.createdByUsername || "") !== archiveUserFilter
      ) {
        return false;
      }
      if (q) {
        const hay = `${arch.baseName} ${arch.xlsxFilename} ${arch.zipFilename} ${
          arch.topic
        } ${arch.difficultyMode} ${arch.startId} ${arch.endId} ${
          arch.createdByName || ""
        } ${arch.createdByUsername || ""} ${arch.senderName || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [archives, archiveSearch, archiveUserFilter, archiveViewMode]);

  // Activity Log filter state
  const [logSearch, setLogSearch] = useState("");
  const [logUserFilter, setLogUserFilter] = useState<string>("__ALL__");
  const [logCategoryFilter, setLogCategoryFilter] = useState<string>("all");
  const [clearingLogs, setClearingLogs] = useState(false);

  const uniqueLogUsers = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of users) {
      map.set(u.username, `${u.displayName} (@${u.username})`);
    }
    for (const entry of activityLogs) {
      if (!map.has(entry.username)) {
        map.set(entry.username, `${entry.displayName} (@${entry.username})`);
      }
    }
    return Array.from(map.entries());
  }, [users, activityLogs]);

  const filteredLogs = useMemo(() => {
    const q = logSearch.trim().toLowerCase();
    return activityLogs.filter((entry) => {
      if (logUserFilter !== "__ALL__" && entry.username !== logUserFilter) {
        return false;
      }
      if (logCategoryFilter !== "all") {
        const cat = ACTION_META[entry.action]?.category || "other";
        if (cat !== logCategoryFilter) return false;
      }
      if (q) {
        const hay = `${entry.displayName} ${entry.username} ${entry.action} ${
          entry.chapter || ""
        } ${entry.summary} ${entry.details || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [activityLogs, logSearch, logUserFilter, logCategoryFilter]);

  const handleClearActivityLogs = async () => {
    setNotice(null);
    setError(null);
    setClearingLogs(true);
    try {
      await clearActivityLogsInDb();
      setNotice("Cleared previous activity log history.");
      await onRefreshAdminData?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to clear logs.");
    } finally {
      setClearingLogs(false);
    }
  };

  // Copy portal invite link state
  const [copiedPortalLink, setCopiedPortalLink] = useState(false);
  const [promotingUserId, setPromotingUserId] = useState<string | null>(null);

  // Bulk assign chapters state (Course > Subject > Chapters)
  const availableCourses = useMemo(
    () => getCatalogCourses(catalogChapters),
    [catalogChapters]
  );
  const [assignCourse, setAssignCourse] = useState<string>("JEE Main");
  const effectiveAssignCourse = availableCourses.includes(assignCourse)
    ? assignCourse
    : availableCourses[0] || "JEE Main";

  const availableSubjects = useMemo(
    () => getCatalogSubjectsForCourse(effectiveAssignCourse, catalogChapters),
    [effectiveAssignCourse, catalogChapters]
  );
  const [assignSubject, setAssignSubject] =
    useState<ApprovedSubject>("Mathematics");
  const effectiveAssignSubject = availableSubjects.includes(assignSubject)
    ? assignSubject
    : availableSubjects[0] || "Physics";

  const [assignUserId, setAssignUserId] = useState<string>(
    contributors[0]?.id || ""
  );
  // Start empty so "Sets, Relations and Functions" is never silently pre-checked
  const [selectedTopics, setSelectedTopics] = useState<ApprovedTopic[]>([]);
  const [assignDiff, setAssignDiff] = useState<DifficultyMode>("Easy");
  const [assignLang, setAssignLang] = useState<LanguageMode>("en");
  const [assignSize, setAssignSize] = useState<string>(
    String(defaultTargetSetSize)
  );
  const [assigning, setAssigning] = useState(false);

  const visibleAssignEntries = useMemo(
    () =>
      getCatalogChaptersFor(
        effectiveAssignCourse,
        effectiveAssignSubject,
        catalogChapters
      ),
    [effectiveAssignCourse, effectiveAssignSubject, catalogChapters]
  );
  const visibleAssignTopics = useMemo(
    () => visibleAssignEntries.map((e) => e.chapter),
    [visibleAssignEntries]
  );

  const catalogGroups = useMemo(() => {
    const groups: Array<{
      label: string;
      course: string;
      subject: string;
      entries: ReturnType<typeof getCatalogChaptersFor>;
    }> = [];
    for (const c of availableCourses) {
      const subjs = getCatalogSubjectsForCourse(c, catalogChapters);
      for (const s of subjs) {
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
  }, [availableCourses, catalogChapters]);

  const handleSwitchAssignCourse = (nextCourse: string) => {
    setAssignCourse(nextCourse);
    const subjs = getCatalogSubjectsForCourse(nextCourse, catalogChapters);
    const nextSubj = subjs.includes(assignSubject)
      ? assignSubject
      : subjs[0] || "Physics";
    setAssignSubject(nextSubj);
    const nextEntries = getCatalogChaptersFor(
      nextCourse,
      nextSubj,
      catalogChapters
    );
    setSelectedTopics([]);
    setAssignSize(
      String(
        getRecommendedSetSize(
          nextSubj,
          assignDiff,
          defaultTargetSetSize,
          nextEntries[0]
        )
      )
    );
  };

  const handleSwitchAssignSubject = (nextSubject: ApprovedSubject) => {
    setAssignSubject(nextSubject);
    const nextEntries = getCatalogChaptersFor(
      effectiveAssignCourse,
      nextSubject,
      catalogChapters
    );
    const nextList = nextEntries.map((e) => e.chapter);
    setSelectedTopics((prev) => prev.filter((t) => nextList.includes(t)));
    setAssignSize(
      String(
        getRecommendedSetSize(
          nextSubject,
          assignDiff,
          defaultTargetSetSize,
          nextEntries[0]
        )
      )
    );
  };

  const handleChangeAssignDiff = (nextDiff: DifficultyMode) => {
    setAssignDiff(nextDiff);
    setAssignSize(
      String(
        getRecommendedSetSize(
          effectiveAssignSubject,
          nextDiff,
          defaultTargetSetSize,
          visibleAssignEntries[0]
        )
      )
    );
  };

  const toggleTopic = (topic: ApprovedTopic) => {
    setSelectedTopics((prev) =>
      prev.includes(topic) ? prev.filter((t) => t !== topic) : [...prev, topic]
    );
  };

  // Resolve issue request state
  const [resolveNotes, setResolveNotes] = useState<Record<string, string>>({});
  const [reassignTopics, setReassignTopics] = useState<
    Record<string, ApprovedTopic>
  >({});

  // Notices
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleCopyPortalLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.origin);
      setCopiedPortalLink(true);
      setTimeout(() => setCopiedPortalLink(false), 2500);
    } catch {
      setNotice(`Share this link with your team: ${window.location.origin}`);
    }
  };

  const handlePromoteToAdmin = async (u: SafePortalUser) => {
    setNotice(null);
    setError(null);
    setPromotingUserId(u.id);
    try {
      await promoteUserToAdminInDb(u.id, currentUser.id);
      void recordActivityLogInDb({
        user: currentUser,
        action: "user_updated",
        summary: `Promoted ${u.displayName} (@${u.username}) to Admin`,
      }).catch(() => {});
      setNotice(
        `${u.displayName} (@${u.username}) now has Admin permissions.`
      );
      await onRefreshAdminData?.();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Failed to promote user to Admin."
      );
    } finally {
      setPromotingUserId(null);
    }
  };

  const handleDeleteUser = async (u: SafePortalUser) => {
    setNotice(null);
    setError(null);
    try {
      await deleteTeamUserInDb(u.id);
      void recordActivityLogInDb({
        user: currentUser,
        action: "user_deleted",
        summary: `Removed contributor ${u.displayName} (@${u.username})`,
      }).catch(() => {});
      setNotice(`Removed contributor @${u.username}.`);
      await onRefreshAdminData?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to remove user.");
    }
  };

  const handleBulkAssignTopics = async (e: React.FormEvent) => {
    e.preventDefault();
    if (contributors.length === 0) {
      setError(
        "No contributors have signed in yet. Share the portal link so your team can sign in with Google."
      );
      return;
    }
    if (selectedTopics.length === 0) {
      setError(`Select at least one ${effectiveAssignSubject} chapter to assign.`);
      return;
    }
    const targetUsers =
      assignUserId === "__ALL__"
        ? contributors
        : contributors.filter(
            (c) => c.id === (assignUserId || contributors[0]?.id)
          );
    if (targetUsers.length === 0) {
      setError("Please select a contributor to assign chapters to.");
      return;
    }

    setNotice(null);
    setError(null);
    setAssigning(true);
    try {
      const targetQty = Math.max(
        1,
        Math.min(200, parseInt(assignSize, 10) || defaultTargetSetSize)
      );
      const { created, skipped } = await createBulkAssignmentsInDb({
        targets: targetUsers,
        course: effectiveAssignCourse,
        subject: effectiveAssignSubject,
        topics: selectedTopics,
        difficultyMode: assignDiff,
        languageMode: assignLang,
        targetSetSize: targetQty,
        assignedBy: currentUser.username,
        existingAssignments: assignments,
      });

      void recordActivityLogInDb({
        user: currentUser,
        action:
          created.length > 1 ? "chapter_bulk_assigned" : "chapter_assigned",
        chapter:
          selectedTopics.length === 1
            ? selectedTopics[0]
            : `${selectedTopics.length} chapters`,
        summary: `Assigned ${created.length} chapter(s) to ${targetUsers
          .map((t) => `@${t.username}`)
          .join(", ")}`,
        details: `${assignDiff} · Fixed ${targetQty} Qs · ${assignLang}`,
      }).catch(() => {});

      const skippedMsg =
        skipped.length > 0
          ? ` (${skipped.length} already active skipped.)`
          : "";
      setNotice(
        `Bulk assigned ${created.length} chapter(s) (${assignDiff} · Fixed ${targetQty} Qs each).${skippedMsg}`
      );
      setSelectedTopics([]);
      await onRefreshAdminData?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Bulk assignment failed.");
    } finally {
      setAssigning(false);
    }
  };

  const handleReopenAssignment = async (id: string) => {
    setNotice(null);
    setError(null);
    try {
      const target = assignments.find((a) => a.id === id);
      await reopenAssignmentInDb(id);
      if (target) {
        void recordActivityLogInDb({
          user: currentUser,
          action: "chapter_reopened",
          chapter: target.topic,
          summary: `Reopened "${target.topic}" for ${target.displayName} (@${target.username})`,
        }).catch(() => {});
      }
      setNotice(
        target
          ? `Reopened "${target.topic}" for ${target.displayName}.`
          : "Reopened chapter."
      );
      await onRefreshAdminData?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Reopen failed.");
    }
  };

  const handleDeleteAssignment = async (id: string) => {
    setNotice(null);
    setError(null);
    try {
      const target = assignments.find((a) => a.id === id);
      await deleteAssignmentInDb(id);
      if (target) {
        void recordActivityLogInDb({
          user: currentUser,
          action: "chapter_deleted",
          chapter: target.topic,
          summary: `Removed chapter "${target.topic}" from ${target.displayName} (@${target.username})`,
        }).catch(() => {});
      }
      setNotice("Removed chapter assignment.");
      await onRefreshAdminData?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Remove failed.");
    }
  };

  const handleResolveIssue = async (
    reqItem: ChapterIssueRequest,
    action: "reopen" | "reassign" | "resolve"
  ) => {
    setNotice(null);
    setError(null);
    try {
      const newTopic =
        reassignTopics[reqItem.id] || reqItem.requestedTopic || reqItem.topic;
      await resolveIssueRequestInDb({
        reqItem,
        action,
        newTopic: action === "reassign" ? newTopic : undefined,
        adminNote: resolveNotes[reqItem.id] || "",
        adminUsername: currentUser.username,
        defaultTargetSetSize,
        allAssignments: assignments,
      });

      void recordActivityLogInDb({
        user: currentUser,
        action: "issue_resolved",
        chapter: action === "reassign" ? newTopic : reqItem.topic,
        summary:
          action === "reopen"
            ? `Reopened "${reqItem.topic}" for @${reqItem.username}`
            : action === "reassign"
            ? `Reassigned @${reqItem.username} from "${reqItem.topic}" to "${newTopic}"`
            : `Resolved chapter request from @${reqItem.username}`,
        details: resolveNotes[reqItem.id] || undefined,
      }).catch(() => {});

      setNotice(
        action === "reopen"
          ? `Reopened "${reqItem.topic}" for ${reqItem.displayName}.`
          : action === "reassign"
          ? `Reassigned ${reqItem.displayName} to "${newTopic}".`
          : `Marked request from ${reqItem.displayName} as resolved.`
      );
      await onRefreshAdminData?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to resolve request.");
    }
  };

  const pendingRequests = issueRequests.filter((r) => r.status === "pending");
  const activeAssignments = assignments.filter((a) => a.status === "assigned");
  const completedAssignments = assignments.filter(
    (a) => a.status === "completed"
  );
  const pendingReviewCount = completedAssignments.filter(
    (a) => a.reviewStatus !== "approved"
  ).length;
  const approvedWorkCount = completedAssignments.filter(
    (a) => a.reviewStatus === "approved"
  ).length;

  return (
    <div className="flex flex-col gap-6">
      {/* Aggregated Team Overview KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <div className="text-[11px] font-mono text-slate-500 uppercase">
            Contributors
          </div>
          <div className="text-xl font-bold text-slate-900 font-display mt-0.5 tabular-nums">
            {contributors.length}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <div className="text-[11px] font-mono text-slate-500 uppercase">
            Active Chapters
          </div>
          <div className="text-xl font-bold text-slate-900 font-display mt-0.5 tabular-nums">
            {activeAssignments.length}
          </div>
        </div>
        <div className="bg-white border border-amber-200 rounded-xl px-4 py-3">
          <div className="text-[11px] font-mono text-amber-700 uppercase">
            Pending Review
          </div>
          <div className="text-xl font-bold text-amber-700 font-display mt-0.5 tabular-nums">
            {pendingReviewCount}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <div className="text-[11px] font-mono text-slate-500 uppercase">
            Approved Work
          </div>
          <div className="text-xl font-bold text-emerald-700 font-display mt-0.5 tabular-nums">
            {approvedWorkCount}{" "}
            <span className="text-xs font-mono font-normal text-slate-400">
              / {completedAssignments.length}
            </span>
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <div className="text-[11px] font-mono text-slate-500 uppercase">
            Shared Bundles
          </div>
          <div className="text-xl font-bold text-emerald-700 font-display mt-0.5 tabular-nums">
            {sharedArchivesCount}{" "}
            <span className="text-xs font-mono font-normal text-slate-400">
              / {archives.length}
            </span>
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3">
          <div className="text-[11px] font-mono text-slate-500 uppercase">
            Live In-Progress
          </div>
          <div className="text-xl font-bold text-sky-700 font-display mt-0.5 tabular-nums">
            {workspaceDrafts.length}
          </div>
        </div>
      </div>

      {(notice || error) && (
        <div className="flex flex-col gap-2">
          {notice && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5 flex items-center justify-between">
              <span>{notice}</span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-emerald-700 font-semibold hover:underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}
          {error && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5 flex items-center justify-between">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                className="text-red-700 font-semibold hover:underline cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}

      {/* Submitted Work Review Queue (Approve / Reject with Comment) & Per-User Payout Ledger */}
      <AdminWorkReviewPayoutCard
        currentUser={currentUser}
        users={users}
        assignments={assignments}
        archives={archives}
        catalogChapters={catalogChapters}
        onDownloadArchive={onDownloadArchive}
        onRefreshAdminData={onRefreshAdminData}
      />

      {/* Top Grid: Create Contributors + Assign Chapter (Portal-Only Gemini/OpenAI) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* 1. Team Access & Google Sign-In Onboarding */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 font-display flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-slate-700" />
              <span>Team Access &amp; Google Sign-In</span>
            </h2>
            <span className="text-[11px] font-mono text-emerald-700">
              Firestore Cloud · Real-Time Sync
            </span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Share the portal link below with your team. Each contributor clicks{" "}
            <strong>Continue with Google</strong> and immediately appears in{" "}
            <strong>Team Accounts</strong> below, ready for bulk chapter
            assignment. Every chapter, live draft, shared{" "}
            <code className="font-mono">.xlsx</code> +{" "}
            <code className="font-mono">.zip</code> bundle, and activity event
            is permanently stored in Firebase Firestore.
          </p>
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 flex flex-col gap-2">
            <div className="text-[11px] font-semibold text-slate-700">
              Portal Link for Contributors
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={
                  typeof window !== "undefined" ? window.location.origin : ""
                }
                className="flex-1 px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg text-slate-700"
              />
              <button
                type="button"
                onClick={() => void handleCopyPortalLink()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer shrink-0"
              >
                {copiedPortalLink ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy Link</span>
                  </>
                )}
              </button>
            </div>
          </div>
          {/* Republish Shared Portal & Automatic Team Refresh Guide */}
          <div className="bg-amber-50/60 border border-amber-200 rounded-lg p-3 flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-bold text-amber-950">
                Republish Shared Portal &amp; Team Version Sync
              </div>
              <div className="flex items-center gap-1.5">
                {currentBuildId && (
                  <span className="px-1.5 py-0.5 rounded bg-white border border-amber-200 font-mono text-[10px] text-amber-900">
                    Build {currentBuildId}
                  </span>
                )}
                {onCheckForUpdate && (
                  <button
                    type="button"
                    disabled={checkingUpdate}
                    onClick={() => void onCheckForUpdate()}
                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-semibold text-amber-950 bg-white hover:bg-amber-100 border border-amber-200 rounded cursor-pointer disabled:opacity-40"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${checkingUpdate ? "animate-spin" : ""}`}
                    />
                    <span>
                      {checkingUpdate ? "Checking..." : "Check Live Version"}
                    </span>
                  </button>
                )}
              </div>
            </div>
            <ol className="text-[11px] text-amber-950/90 space-y-1 list-decimal list-inside leading-relaxed">
              <li>
                After code updates in AI Studio, click <strong>Share</strong>{" "}
                (top-right in Google AI Studio) and update/re-share the app so
                the <strong>Shared App URL</strong> serves the newest build.
              </li>
              <li>
                Open contributor tabs automatically check every 60 seconds and
                show a one-click <strong>Refresh Now</strong> banner—no browser
                cache clearing needed.
              </li>
              <li>
                Check the monospace <strong>Build</strong> stamp in the bottom
                footer to verify an operator is on the latest release.
              </li>
            </ol>
            {versionCheckNote && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-amber-200/70 text-[11px] font-mono text-amber-950">
                <span>{versionCheckNote}</span>
                {updateAvailable && onReloadApp && (
                  <button
                    type="button"
                    onClick={onReloadApp}
                    className="px-2.5 py-1 text-[10px] font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded cursor-pointer"
                  >
                    Refresh to {latestBuildId}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
            <span>
              Admins: <strong>{admins.length}</strong> · Contributors:{" "}
              <strong>{contributors.length}</strong>
            </span>
            <span>Need another Admin? Click &ldquo;Make Admin&rdquo; below.</span>
          </div>
        </section>

        {/* 2. Bulk Assign Chapters / Topics to Contributor(s) */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900 font-display flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-slate-700" />
              <span>Bulk Assign Chapters</span>
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {availableCourses.length > 1 && (
                <select
                  value={effectiveAssignCourse}
                  onChange={(e) => handleSwitchAssignCourse(e.target.value)}
                  className="px-2 py-0.5 text-[11px] font-semibold bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                >
                  {availableCourses.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              )}
              <span className="text-[11px] font-mono text-slate-500">
                {selectedTopics.length} / {visibleAssignTopics.length}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1 text-[11px]">
            {availableSubjects.map((subj) => {
              const count = getCatalogChaptersFor(
                effectiveAssignCourse,
                subj,
                catalogChapters
              ).length;
              const active = subj === effectiveAssignSubject;
              return (
                <button
                  key={subj}
                  type="button"
                  onClick={() => handleSwitchAssignSubject(subj)}
                  className={`px-2.5 py-0.5 rounded-md font-semibold cursor-pointer transition-colors ${
                    active
                      ? subj === "Mathematics"
                        ? "bg-indigo-700 text-white"
                        : "bg-slate-900 text-white"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {subj} ({count})
                </button>
              );
            })}
          </div>

          <p className="text-xs text-slate-500">
            Select one or multiple {effectiveAssignCourse}{" "}
            {effectiveAssignSubject} chapters (or all{" "}
            {visibleAssignTopics.length}) and assign them in one click. Add new
            Courses, Subjects, or Chapters anytime in the Catalog Manager below.
          </p>
          <form
            onSubmit={handleBulkAssignTopics}
            className="flex flex-col gap-2.5"
          >
            <select
              value={assignUserId || contributors[0]?.id || ""}
              onChange={(e) => setAssignUserId(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            >
              {contributors.length === 0 ? (
                <option value="">Waiting for a contributor to sign in...</option>
              ) : (
                <>
                  {contributors.length > 1 && (
                    <option value="__ALL__">
                      All Contributors ({contributors.length} users)
                    </option>
                  )}
                  {contributors.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.displayName} (@{u.username})
                    </option>
                  ))}
                </>
              )}
            </select>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => setSelectedTopics([...visibleAssignTopics])}
                className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
              >
                Select All ({visibleAssignTopics.length})
              </button>
              {effectiveAssignCourse === "JEE Main" &&
              effectiveAssignSubject === "Mathematics" ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTopics([...MATHEMATICS_TOPICS.slice(0, 6)])
                    }
                    className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                  >
                    Algebra (1–6)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTopics([...MATHEMATICS_TOPICS.slice(6, 9)])
                    }
                    className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                  >
                    Calculus (7–9)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTopics([...MATHEMATICS_TOPICS.slice(9)])
                    }
                    className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                  >
                    Coord / 3D / Stat / Trig (10–14)
                  </button>
                </>
              ) : effectiveAssignCourse === "JEE Main" &&
                effectiveAssignSubject === "Physics" ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTopics([...PHYSICS_TOPICS.slice(0, 10)])
                    }
                    className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                  >
                    Class 11 (1–10)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTopics([...PHYSICS_TOPICS.slice(10)])
                    }
                    className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                  >
                    Class 12 (11–20)
                  </button>
                </>
              ) : null}
              <button
                type="button"
                onClick={() => setSelectedTopics([])}
                className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 cursor-pointer"
              >
                Clear
              </button>
            </div>

            <div className="max-h-48 overflow-y-auto border border-slate-200 rounded-lg bg-slate-50 p-2 grid grid-cols-1 sm:grid-cols-2 gap-1">
              {visibleAssignEntries.map((entry, idx) => {
                const t = entry.chapter;
                const checked = selectedTopics.includes(t);
                const workCode = getMathWorkOrderCode(
                  t,
                  assignDiff,
                  catalogChapters
                );
                return (
                  <label
                    key={entry.id}
                    className={`flex items-center gap-2 px-2 py-1 rounded text-[11px] cursor-pointer transition-colors ${
                      checked
                        ? effectiveAssignSubject === "Mathematics"
                          ? "bg-indigo-700 text-white font-medium"
                          : "bg-slate-900 text-white font-medium"
                        : "text-slate-700 hover:bg-slate-200/70"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleTopic(t)}
                      className="accent-slate-900 cursor-pointer shrink-0"
                    />
                    <span className="truncate">
                      {workCode ? (
                        <span
                          className={`font-mono mr-1 text-[10px] ${
                            checked ? "text-indigo-200" : "text-indigo-700"
                          }`}
                        >
                          [{workCode}]
                        </span>
                      ) : (
                        `${idx + 1}. `
                      )}
                      {t}
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <select
                value={assignDiff}
                onChange={(e) =>
                  handleChangeAssignDiff(e.target.value as DifficultyMode)
                }
                className="px-2 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              >
                <option value="Easy">Easy</option>
                <option value="Medium">Medium</option>
                <option value="Hard">Hard</option>
                <option value="Mixed 20/60/20">Mixed 20/60/20</option>
              </select>
              <select
                value={assignLang}
                onChange={(e) => setAssignLang(e.target.value as LanguageMode)}
                className="px-2 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              >
                <option value="en">EN</option>
                <option value="en+hi">EN+HI</option>
              </select>
              <input
                type="number"
                min={1}
                max={200}
                value={assignSize}
                onChange={(e) => setAssignSize(e.target.value)}
                title="Fixed number of questions required per chapter before file generation"
                className="px-2 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={
                assigning ||
                contributors.length === 0 ||
                selectedTopics.length === 0
              }
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-lg cursor-pointer"
            >
              <span>
                {assigning
                  ? "Assigning Chapters..."
                  : `Bulk Assign ${selectedTopics.length} ${effectiveAssignSubject} Chapter${
                      selectedTopics.length === 1 ? "" : "s"
                    } (Fixed ${assignSize || defaultTargetSetSize} Qs Each)`}
              </span>
            </button>
          </form>
        </section>
      </div>

      {/* Course > Subject > Chapter Catalog Manager (Manual & Bulk Add) */}
      <CatalogManagerCard
        currentUser={currentUser}
        catalogChapters={catalogChapters}
        onCatalogChanged={(addedCourse, addedSubject) => {
          setAssignCourse(addedCourse);
          setAssignSubject(addedSubject);
        }}
      />

      {/* Shared Contributor Work & Generated Files */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Share2 className="w-4 h-4 text-emerald-700" />
            <h2 className="text-sm font-bold text-slate-900 font-display">
              Shared Contributor Work &amp; Generated Files ({archives.length}{" "}
              Total · {sharedArchivesCount} Shared)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setArchiveViewMode("all")}
                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                  archiveViewMode === "all"
                    ? "bg-slate-900 text-white"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                All Files ({archives.length})
              </button>
              <button
                type="button"
                onClick={() => setArchiveViewMode("shared")}
                className={`px-2.5 py-1 rounded-md font-medium cursor-pointer transition-colors ${
                  archiveViewMode === "shared"
                    ? "bg-emerald-700 text-white"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                Shared by Contributors ({sharedArchivesCount})
              </button>
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={archiveSearch}
                onChange={(e) => setArchiveSearch(e.target.value)}
                placeholder="Search chapter, user, file..."
                className="pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 w-48"
              />
            </div>

            <select
              value={archiveUserFilter}
              onChange={(e) => setArchiveUserFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            >
              <option value="__ALL__">All Contributors</option>
              {uniqueArchiveAuthors.map(([uname, label]) => (
                <option key={uname} value={uname}>
                  {label}
                </option>
              ))}
            </select>

            {onRefreshAdminData && (
              <button
                type="button"
                onClick={() => void onRefreshAdminData()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Refresh</span>
              </button>
            )}
          </div>
        </div>

        {filteredArchives.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            {archives.length === 0
              ? "No generated or shared contributor bundles yet. As soon as a contributor completes a chapter or clicks Share to Admin, their .xlsx and .zip files appear right here."
              : "No bundles match your current filter."}
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[420px] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10">
                <tr className="bg-slate-900 text-white font-mono text-[11px]">
                  <th className="py-2.5 px-4">Matching Bundle (.xlsx + .zip)</th>
                  <th className="py-2.5 px-4">Chapter &amp; Level</th>
                  <th className="py-2.5 px-4">Questions</th>
                  <th className="py-2.5 px-4">Submitted By</th>
                  <th className="py-2.5 px-4">Status</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredArchives.map((arch) => (
                  <tr key={arch.id} className="hover:bg-slate-50 align-middle">
                    <td className="py-2.5 px-4">
                      <div className="font-mono font-semibold text-slate-900">
                        {arch.xlsxFilename}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {arch.zipFilename} · {arch.svgCount} SVG
                        {arch.svgCount === 1 ? "" : "s"}
                      </div>
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-slate-900 flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold ${
                            getSubjectForTopic(arch.topic) === "Mathematics"
                              ? "bg-indigo-50 text-indigo-800 border border-indigo-200"
                              : "bg-slate-100 text-slate-700 border border-slate-200"
                          }`}
                        >
                          {getMathWorkOrderCode(
                            arch.topic,
                            arch.difficultyMode
                          ) || getSubjectForTopic(arch.topic)}
                        </span>
                        <span>{arch.topic}</span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {getSubjectForTopic(arch.topic)} · {arch.difficultyMode}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                      <div className="font-semibold text-slate-900">
                        {arch.startId}–{arch.endId}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {arch.uniqueQuestionCount} Qs
                      </div>
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <div className="font-semibold text-slate-900">
                        {arch.createdByName ||
                          arch.senderName ||
                          "Portal User"}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {arch.createdByUsername
                          ? `@${arch.createdByUsername}`
                          : arch.source}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      {arch.sharedWithAdmin ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="inline-flex items-center gap-1 w-fit px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-mono text-[10px] font-semibold">
                            <CheckCircle2 className="w-3 h-3" />
                            SHARED
                          </span>
                          <span className="text-[10px] font-mono text-slate-500">
                            {new Date(
                              arch.sharedAt || arch.createdAt
                            ).toLocaleString()}
                          </span>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-0.5">
                          <span className="inline-flex items-center w-fit px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 font-mono text-[10px] font-semibold">
                            ARCHIVED
                          </span>
                          <span className="text-[10px] font-mono text-slate-500">
                            {new Date(arch.createdAt).toLocaleString()}
                          </span>
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void onDownloadArchive(arch.id, "both")}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
                          title="Download matching .xlsx + .zip"
                        >
                          <Download className="w-3 h-3" />
                          <span>.xlsx + .zip</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDownloadArchive(arch.id, "xlsx")}
                          className="inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                          title="Download Excel (.xlsx)"
                        >
                          <FileSpreadsheet className="w-3 h-3" />
                          <span>.xlsx</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDownloadArchive(arch.id, "zip")}
                          className="inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                          title="Download Diagrams (.zip)"
                        >
                          <FolderArchive className="w-3 h-3" />
                          <span>.zip</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDownloadArchive(arch.id, "load")}
                          className="inline-flex items-center gap-1 px-2 py-1.5 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                          title="Open and inspect inside the Ingestion & Grid tab"
                        >
                          <ExternalLink className="w-3 h-3" />
                          <span>Open</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteArchive(arch.id)}
                          className="p-1.5 text-slate-400 hover:text-red-600 cursor-pointer"
                          title="Delete archived bundle"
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

      {/* Live Contributor Workspaces (In-Progress Drafts Synced Automatically) */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-sky-700" />
            <h2 className="text-sm font-bold text-slate-900 font-display">
              Live Contributor Workspaces — In-Progress ({workspaceDrafts.length})
            </h2>
          </div>
          <span className="text-[11px] font-mono text-sky-700">
            Live Cloud Sync
          </span>
        </div>
        {workspaceDrafts.length === 0 ? (
          <div className="p-5 text-center text-xs text-slate-500">
            No contributors currently have unsaved in-progress question drafts.
            As soon as a contributor extracts questions in their Assigned
            Workspace, their live progress appears here automatically.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {workspaceDrafts.map((draft) => {
              const pct = Math.min(
                100,
                Math.round(
                  (draft.uniqueQuestionCount / Math.max(1, draft.targetSetSize)) *
                    100
                )
              );
              return (
                <div
                  key={draft.id}
                  className="px-5 py-3 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-slate-50"
                >
                  <div className="flex flex-col gap-0.5 min-w-[220px]">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-900">
                        {draft.displayName} (@{draft.username})
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono font-semibold text-slate-800">
                        {draft.topic}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        ({draft.difficultyMode})
                      </span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500">
                      Collected {draft.uniqueQuestionCount} /{" "}
                      {draft.targetSetSize} Qs ({draft.startId}–{draft.endId}) ·{" "}
                      {draft.svgCount} SVG{draft.svgCount === 1 ? "" : "s"} ·
                      Updated {new Date(draft.updatedAt).toLocaleString()}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="w-28 h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          pct >= 100 ? "bg-emerald-600" : "bg-sky-600"
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                    <span className="font-mono text-[11px] font-semibold text-slate-700 w-10 text-right">
                      {pct}%
                    </span>
                    <button
                      type="button"
                      onClick={() => void onInspectDraft(draft.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                      title="Open contributor's in-progress questions in Grid"
                    >
                      <ExternalLink className="w-3 h-3" />
                      <span>Inspect</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDeleteDraft(draft.id)}
                      className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                      title="Clear draft entry"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Chapter Issue Requests ("Chapter Gone Wrong") */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            <h2 className="text-sm font-bold text-slate-900 font-display">
              Chapter Issue Requests ({pendingRequests.length} Pending ·{" "}
              {issueRequests.length} Total)
            </h2>
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            Live Updates
          </span>
        </div>

        {issueRequests.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No chapter correction requests submitted yet. Contributors can
            report if a chapter went wrong directly from their portal workspace.
          </div>
        ) : (
          <div className="divide-y divide-slate-200">
            {issueRequests.map((req) => (
              <div
                key={req.id}
                className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
              >
                <div className="flex flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-bold text-slate-900">
                      {req.displayName} (@{req.username})
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="font-mono font-semibold text-slate-800">
                      {req.topic}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                        req.status === "pending"
                          ? "bg-amber-100 text-amber-900"
                          : "bg-emerald-100 text-emerald-900"
                      }`}
                    >
                      {req.status.replace(/_/g, " ").toUpperCase()}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700">{req.reason}</p>
                  {req.requestedTopic && (
                    <p className="text-[11px] text-slate-500">
                      Requested replacement chapter:{" "}
                      <strong className="text-slate-800">
                        {req.requestedTopic}
                      </strong>
                    </p>
                  )}
                  {req.adminNote && (
                    <p className="text-[11px] text-emerald-700">
                      Admin Note: {req.adminNote}
                    </p>
                  )}
                </div>

                {req.status === "pending" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={resolveNotes[req.id] || ""}
                      onChange={(e) =>
                        setResolveNotes((prev) => ({
                          ...prev,
                          [req.id]: e.target.value,
                        }))
                      }
                      placeholder="Optional note to user..."
                      className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md w-44"
                    />
                    <select
                      value={
                        reassignTopics[req.id] ||
                        req.requestedTopic ||
                        req.topic
                      }
                      onChange={(e) =>
                        setReassignTopics((prev) => ({
                          ...prev,
                          [req.id]: e.target.value as ApprovedTopic,
                        }))
                      }
                      className="px-2 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-md max-w-[165px]"
                    >
                      {catalogGroups.map((g) => (
                        <optgroup key={g.label} label={g.label}>
                          {g.entries.map((entry) => (
                            <option key={entry.id} value={entry.chapter}>
                              {entry.code ? `[${entry.code}] ` : ""}
                              {entry.chapter}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => handleResolveIssue(req, "reopen")}
                      className="px-2.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
                    >
                      Reopen Chapter
                    </button>
                    <button
                      type="button"
                      onClick={() => handleResolveIssue(req, "reassign")}
                      className="px-2.5 py-1.5 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                    >
                      Reassign Topic
                    </button>
                    <button
                      type="button"
                      onClick={() => handleResolveIssue(req, "resolve")}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      Dismiss
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Team Members Directory */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-slate-700" />
            <h2 className="text-sm font-bold text-slate-900 font-display">
              Team Accounts ({contributors.length} Contributors)
            </h2>
          </div>
          <span className="text-xs font-mono text-slate-500">
            Web Portal · Gemini / OpenAI
          </span>
        </div>
        {contributors.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No contributors have signed in yet. Share the portal link above so
            team members can sign in with Google and appear here automatically.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-900 text-white font-mono text-[11px]">
                  <th className="py-2.5 px-4">Contributor</th>
                  <th className="py-2.5 px-4">Permissions</th>
                  <th className="py-2.5 px-4">Assigned / Completed</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {contributors.map((u) => {
                  const userActive = assignments.filter(
                    (a) => a.userId === u.id && a.status === "assigned"
                  );
                  const userDone = assignments.filter(
                    (a) => a.userId === u.id && a.status === "completed"
                  );
                  const userSharedFiles = archives.filter(
                    (arch) =>
                      arch.createdByUserId === u.id ||
                      arch.createdByUsername === u.username
                  );
                  const userDrafts = workspaceDrafts.filter(
                    (d) => d.userId === u.id
                  );
                  return (
                    <tr key={u.id} className="hover:bg-slate-50">
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-900">
                          {u.displayName}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">
                          @{u.username}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-slate-600">
                        Add / Delete Chapters &amp; Files · Extract (Gemini/OpenAI)
                        · Download All · Logged
                      </td>
                      <td className="py-2.5 px-4 text-slate-700">
                        <strong>{userActive.length}</strong> active ·{" "}
                        <span className="text-emerald-700 font-medium">
                          {userDone.length} done
                        </span>{" "}
                        ·{" "}
                        <span className="text-emerald-800 font-mono">
                          {userSharedFiles.length} shared file
                          {userSharedFiles.length === 1 ? "" : "s"}
                        </span>
                        {userDrafts.length > 0 && (
                          <span className="text-sky-700 font-mono">
                            {" "}
                            · {userDrafts.length} in progress
                          </span>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={promotingUserId === u.id}
                            onClick={() => handlePromoteToAdmin(u)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-40 rounded cursor-pointer"
                            title="Grant Admin access to this team member"
                          >
                            <ShieldCheck className="w-3 h-3" />
                            <span>
                              {promotingUserId === u.id
                                ? "Updating..."
                                : "Make Admin"}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteUser(u)}
                            className="p-1.5 text-slate-400 hover:text-red-600 cursor-pointer"
                            title="Remove contributor account"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Active & Completed Chapter Assignments */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h3 className="text-sm font-bold text-slate-900 font-display">
              Active Assigned Chapters ({activeAssignments.length})
            </h3>
          </div>
          {activeAssignments.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              No active chapters assigned right now.
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {activeAssignments.map((a) => {
                const subj = getSubjectForTopic(a.topic);
                const mathCode = getMathWorkOrderCode(a.topic, a.difficultyMode);
                return (
                  <div
                    key={a.id}
                    className="px-4 py-3 flex items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-slate-900 flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold ${
                            subj === "Mathematics"
                              ? "bg-indigo-50 text-indigo-800 border border-indigo-200"
                              : "bg-slate-100 text-slate-700 border border-slate-200"
                          }`}
                        >
                          {mathCode || subj}
                        </span>
                        <span>{a.topic}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {a.displayName} (@{a.username}) · {subj} ·{" "}
                        {a.difficultyMode} · Fixed {a.targetSetSize} Qs ·{" "}
                        {a.languageMode}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDeleteAssignment(a.id)}
                      className="p-1.5 text-slate-400 hover:text-red-600 cursor-pointer"
                      title="Remove assignment"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h3 className="text-sm font-bold text-slate-900 font-display">
              Completed &amp; Removed Chapters ({completedAssignments.length})
            </h3>
          </div>
          {completedAssignments.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">
              Completed chapters appear here automatically after contributors
              finish their sets.
            </div>
          ) : (
            <div className="divide-y divide-slate-200">
              {completedAssignments.map((a) => {
                const linkedArchive = a.completedArchiveId
                  ? archives.find((arch) => arch.id === a.completedArchiveId)
                  : undefined;
                const subj = getSubjectForTopic(a.topic);
                const mathCode = getMathWorkOrderCode(a.topic, a.difficultyMode);
                return (
                  <div
                    key={a.id}
                    className="px-4 py-3 flex items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <div className="font-semibold text-slate-900 flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold ${
                            subj === "Mathematics"
                              ? "bg-indigo-50 text-indigo-800 border border-indigo-200"
                              : "bg-slate-100 text-slate-700 border border-slate-200"
                          }`}
                        >
                          {mathCode || subj}
                        </span>
                        <span>{a.topic}</span>
                        {a.completedQuestionRange && (
                          <span className="font-mono text-emerald-700 font-normal">
                            ({a.completedQuestionRange})
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {a.displayName} (@{a.username}) · {subj} · Completed{" "}
                        {a.completedAt
                          ? new Date(a.completedAt).toLocaleString()
                          : ""}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {linkedArchive && (
                        <button
                          type="button"
                          onClick={() =>
                            void onDownloadArchive(linkedArchive.id, "both")
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded cursor-pointer"
                          title="Download completed .xlsx + .zip"
                        >
                          <Download className="w-3 h-3" />
                          <span>.xlsx + .zip</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleReopenAssignment(a.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                        title="Reopen chapter for this user"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>Reopen</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* Live Activity Log (Audit Trail of Every User & Admin Action) */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-slate-800" />
            <h2 className="text-sm font-bold text-slate-900 font-display">
              Live Activity Log ({filteredLogs.length}
              {filteredLogs.length !== activityLogs.length
                ? ` of ${activityLogs.length}`
                : ""}{" "}
              Events)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Search user, chapter, file..."
                className="pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 w-48"
              />
            </div>

            <select
              value={logUserFilter}
              onChange={(e) => setLogUserFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            >
              <option value="__ALL__">All Users</option>
              {uniqueLogUsers.map(([uname, label]) => (
                <option key={uname} value={uname}>
                  {label}
                </option>
              ))}
            </select>

            <select
              value={logCategoryFilter}
              onChange={(e) => setLogCategoryFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            >
              <option value="all">All Actions</option>
              <option value="deletions">Deletions Only</option>
              <option value="extractions">Extractions &amp; Uploads</option>
              <option value="chapters">Chapters &amp; Issues</option>
              <option value="archives">Downloads &amp; Archives</option>
              <option value="auth">Auth &amp; Team</option>
            </select>

            {onRefreshAdminData && (
              <button
                type="button"
                onClick={() => void onRefreshAdminData()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Refresh</span>
              </button>
            )}

            {activityLogs.length > 0 && (
              <button
                type="button"
                disabled={clearingLogs}
                onClick={handleClearActivityLogs}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-50 rounded-lg cursor-pointer"
                title="Clear activity log history"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{clearingLogs ? "Clearing..." : "Clear Log"}</span>
              </button>
            )}
          </div>
        </div>

        {filteredLogs.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            {activityLogs.length === 0
              ? "No activity recorded yet. Every sign-in, image paste/upload, extraction, chapter change, download, and deletion will appear here automatically."
              : "No activity entries match your current filter."}
          </div>
        ) : (
          <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10">
                <tr className="bg-slate-900 text-white font-mono text-[11px]">
                  <th className="py-2.5 px-4 whitespace-nowrap">Time</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">User</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Action</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Chapter</th>
                  <th className="py-2.5 px-4">Activity Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredLogs.map((entry) => {
                  const meta = ACTION_META[entry.action] || {
                    label: entry.action,
                    category: "other",
                    badgeClass: "bg-slate-100 text-slate-700 border-slate-200",
                  };
                  return (
                    <tr key={entry.id} className="hover:bg-slate-50 align-top">
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                        {new Date(entry.timestamp).toLocaleString()}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <div className="font-semibold text-slate-900">
                          {entry.displayName}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500">
                          @{entry.username} · {entry.role}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <span
                          className={`inline-block px-2 py-0.5 rounded border text-[10px] font-mono font-semibold uppercase ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                        {entry.chapter || "—"}
                      </td>
                      <td className="py-2.5 px-4 text-slate-800">
                        <div className="font-medium">{entry.summary}</div>
                        {entry.details && (
                          <div className="text-[11px] text-slate-500 mt-0.5 break-words">
                            {entry.details}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
