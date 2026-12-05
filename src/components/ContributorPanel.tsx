import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock,
  FolderPlus,
  MessageSquareWarning,
  RotateCcw,
  Trash2,
  Wallet,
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
  CatalogChapter,
  ChapterIssueRequest,
  IssueType,
  SafePortalUser,
  TopicAssignment,
} from "../types/portalAuth";
import {
  createBulkAssignmentsInDb,
  createIssueRequestInDb,
  deleteAssignmentInDb,
  recordActivityLogInDb,
} from "../services/firestorePortal";

interface ContributorPanelProps {
  user: SafePortalUser;
  activeAssignments: TopicAssignment[];
  completedAssignments: TopicAssignment[];
  issueRequests: ChapterIssueRequest[];
  catalogChapters: CatalogChapter[];
  selectedAssignmentId: string;
  defaultTargetSetSize: number;
  onSelectAssignment: (assignment: TopicAssignment) => void;
  onLoadArchiveToFix?: (
    archiveId: string,
    assignment: TopicAssignment
  ) => Promise<void> | void;
  onAssignmentDeleted?: (deletedId: string) => void;
  onRefreshMe?: () => Promise<void> | void;
}

export const ContributorPanel: React.FC<ContributorPanelProps> = ({
  user,
  activeAssignments,
  completedAssignments,
  issueRequests,
  catalogChapters,
  selectedAssignmentId,
  defaultTargetSetSize,
  onSelectAssignment,
  onLoadArchiveToFix,
  onAssignmentDeleted,
  onRefreshMe,
}) => {
  // Create / Bulk Self-Assign Chapters state (Course > Subject > Chapters)
  const availableCourses = useMemo(
    () => getCatalogCourses(catalogChapters),
    [catalogChapters]
  );
  const [createCourse, setCreateCourse] = useState<string>("JEE Main");
  const effectiveCreateCourse = availableCourses.includes(createCourse)
    ? createCourse
    : availableCourses[0] || "JEE Main";

  const availableSubjects = useMemo(
    () => getCatalogSubjectsForCourse(effectiveCreateCourse, catalogChapters),
    [effectiveCreateCourse, catalogChapters]
  );
  const [createSubject, setCreateSubject] =
    useState<ApprovedSubject>("Mathematics");
  const effectiveCreateSubject = availableSubjects.includes(createSubject)
    ? createSubject
    : availableSubjects[0] || "Physics";

  // Start with NO chapters pre-checked so "Sets, Relations and Functions" is NEVER silently added!
  const [selectedTopics, setSelectedTopics] = useState<ApprovedTopic[]>([]);
  const [newDiff, setNewDiff] = useState<DifficultyMode>("Easy");
  const [newLang, setNewLang] = useState<LanguageMode>("en");
  const [newTargetSize, setNewTargetSize] = useState<string>(
    String(defaultTargetSetSize || 20)
  );
  const [creatingChapter, setCreatingChapter] = useState(false);

  const visibleCreateEntries = useMemo(
    () =>
      getCatalogChaptersFor(
        effectiveCreateCourse,
        effectiveCreateSubject,
        catalogChapters
      ),
    [effectiveCreateCourse, effectiveCreateSubject, catalogChapters]
  );
  const visibleCreateTopics = useMemo(
    () => visibleCreateEntries.map((e) => e.chapter),
    [visibleCreateEntries]
  );

  const catalogGroups = useMemo(() => {
    const groups: Array<{
      label: string;
      entries: ReturnType<typeof getCatalogChaptersFor>;
    }> = [];
    for (const c of availableCourses) {
      for (const s of getCatalogSubjectsForCourse(c, catalogChapters)) {
        const entries = getCatalogChaptersFor(c, s, catalogChapters);
        if (entries.length > 0) {
          groups.push({ label: `${c} · ${s} (${entries.length})`, entries });
        }
      }
    }
    return groups;
  }, [availableCourses, catalogChapters]);

  const handleSwitchCreateCourse = (nextCourse: string) => {
    setCreateCourse(nextCourse);
    const subjs = getCatalogSubjectsForCourse(nextCourse, catalogChapters);
    const nextSubj = subjs.includes(createSubject)
      ? createSubject
      : subjs[0] || "Physics";
    setCreateSubject(nextSubj);
    const nextEntries = getCatalogChaptersFor(
      nextCourse,
      nextSubj,
      catalogChapters
    );
    setSelectedTopics([]);
    setNewTargetSize(
      String(
        getRecommendedSetSize(
          nextSubj,
          newDiff,
          defaultTargetSetSize || 20,
          nextEntries[0]
        )
      )
    );
  };

  const handleSwitchCreateSubject = (nextSubject: ApprovedSubject) => {
    setCreateSubject(nextSubject);
    const nextEntries = getCatalogChaptersFor(
      effectiveCreateCourse,
      nextSubject,
      catalogChapters
    );
    const nextList = nextEntries.map((e) => e.chapter);
    setSelectedTopics((prev) => prev.filter((t) => nextList.includes(t)));
    setNewTargetSize(
      String(
        getRecommendedSetSize(
          nextSubject,
          newDiff,
          defaultTargetSetSize || 20,
          nextEntries[0]
        )
      )
    );
  };

  const handleChangeNewDiff = (nextDiff: DifficultyMode) => {
    setNewDiff(nextDiff);
    setNewTargetSize(
      String(
        getRecommendedSetSize(
          effectiveCreateSubject,
          nextDiff,
          defaultTargetSetSize || 20,
          visibleCreateEntries[0]
        )
      )
    );
  };

  const toggleTopic = (topic: ApprovedTopic) => {
    setSelectedTopics((prev) =>
      prev.includes(topic) ? prev.filter((t) => t !== topic) : [...prev, topic]
    );
  };

  // Chapter Gone Wrong issue request state
  const [showIssueForm, setShowIssueForm] = useState(false);
  const allUserTopics = [...activeAssignments, ...completedAssignments];
  const [issueTopic, setIssueTopic] = useState<ApprovedTopic>(
    allUserTopics[0]?.topic || "Kinematics"
  );
  const [issueType, setIssueType] = useState<IssueType>("wrong_chapter");
  const [requestedTopic, setRequestedTopic] = useState<ApprovedTopic | "">("");
  const [issueReason, setIssueReason] = useState("");
  const [submittingIssue, setSubmittingIssue] = useState(false);
  const [panelFeedback, setPanelFeedback] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);

  const handleBulkCreateChapters = async (e: React.FormEvent) => {
    e.preventDefault();
    if (selectedTopics.length === 0) {
      setPanelError(
        `Select at least one ${effectiveCreateSubject} chapter to add.`
      );
      return;
    }
    setPanelFeedback(null);
    setPanelError(null);
    setCreatingChapter(true);
    try {
      const targetQty = Math.max(
        1,
        Math.min(200, parseInt(newTargetSize, 10) || defaultTargetSetSize || 20)
      );
      const { created, skipped } = await createBulkAssignmentsInDb({
        targets: [user],
        course: effectiveCreateCourse,
        subject: effectiveCreateSubject,
        topics: selectedTopics,
        difficultyMode: newDiff,
        languageMode: newLang,
        targetSetSize: targetQty,
        assignedBy: user.username,
        existingAssignments: activeAssignments,
      });

      void recordActivityLogInDb({
        user,
        action:
          created.length > 1 ? "chapter_bulk_assigned" : "chapter_assigned",
        chapter:
          selectedTopics.length === 1
            ? selectedTopics[0]
            : `${selectedTopics.length} chapters`,
        summary: `Added ${created.length} chapter(s) to workspace`,
        details: `${newDiff} · Fixed ${targetQty} Qs · ${newLang}`,
      }).catch(() => {});

      const skippedMsg =
        skipped.length > 0
          ? ` (${skipped.length} already active skipped.)`
          : "";
      setPanelFeedback(
        `Added ${created.length} chapter(s) (${newDiff} · Fixed ${targetQty} Questions each).${skippedMsg} Select a chapter on the left and upload PDFs/images until all ${targetQty} questions are collected.`
      );
      setSelectedTopics([]);
      await onRefreshMe?.();
      if (created.length > 0) {
        onSelectAssignment(created[0]);
      }
    } catch (err: unknown) {
      setPanelError(
        err instanceof Error ? err.message : "Could not assign chapters."
      );
    } finally {
      setCreatingChapter(false);
    }
  };

  const [deletingAssignmentId, setDeletingAssignmentId] = useState<string | null>(
    null
  );

  const handleDeleteChapter = async (
    e: React.MouseEvent,
    assignment: TopicAssignment
  ) => {
    e.stopPropagation();
    setPanelFeedback(null);
    setPanelError(null);
    setDeletingAssignmentId(assignment.id);
    try {
      await deleteAssignmentInDb(assignment.id);
      void recordActivityLogInDb({
        user,
        action: "chapter_deleted",
        chapter: assignment.topic,
        summary: `Deleted chapter "${assignment.topic}" (${assignment.difficultyMode} · ${assignment.targetSetSize} Qs)`,
      }).catch(() => {});
      setPanelFeedback(
        `Deleted chapter "${assignment.topic}" (${assignment.difficultyMode} · ${assignment.targetSetSize} Qs).`
      );
      onAssignmentDeleted?.(assignment.id);
      await onRefreshMe?.();
    } catch (err: unknown) {
      setPanelError(
        err instanceof Error ? err.message : "Could not delete chapter."
      );
    } finally {
      setDeletingAssignmentId(null);
    }
  };

  const handleSubmitIssue = async (e: React.FormEvent) => {
    e.preventDefault();
    setPanelFeedback(null);
    setPanelError(null);
    setSubmittingIssue(true);
    try {
      const matched = allUserTopics.find((a) => a.topic === issueTopic);
      await createIssueRequestInDb({
        user,
        assignmentId: matched?.id,
        topic: issueTopic,
        issueType,
        requestedTopic: requestedTopic || undefined,
        reason: issueReason.trim(),
      });
      void recordActivityLogInDb({
        user,
        action: "issue_reported",
        chapter: issueTopic,
        summary: `Reported chapter issue (${issueType}) for "${issueTopic}"`,
        details: issueReason.trim().slice(0, 200),
      }).catch(() => {});
      setIssueReason("");
      setRequestedTopic("");
      setPanelFeedback(
        "Request sent to Admin. Once Admin reopens or reassigns your chapter, it will appear in your Active Chapters."
      );
      setShowIssueForm(false);
      await onRefreshMe?.();
    } catch (err: unknown) {
      setPanelError(
        err instanceof Error ? err.message : "Could not submit request."
      );
    } finally {
      setSubmittingIssue(false);
    }
  };

  const sortedActiveAssignments = useMemo(() => {
    return [...activeAssignments].sort((a, b) => {
      const aRej = a.reviewStatus === "rejected" ? 1 : 0;
      const bRej = b.reviewStatus === "rejected" ? 1 : 0;
      if (aRej !== bRej) return bRej - aRej;
      return (b.reviewedAt || b.assignedAt).localeCompare(
        a.reviewedAt || a.assignedAt
      );
    });
  }, [activeAssignments]);

  const rejectedActiveCount = useMemo(
    () =>
      activeAssignments.filter((a) => a.reviewStatus === "rejected").length,
    [activeAssignments]
  );

  const pendingReviewList = useMemo(
    () => completedAssignments.filter((a) => a.reviewStatus !== "approved"),
    [completedAssignments]
  );

  const approvedList = useMemo(
    () => completedAssignments.filter((a) => a.reviewStatus === "approved"),
    [completedAssignments]
  );

  const approvedQuestionsTotal = useMemo(
    () =>
      approvedList.reduce(
        (sum, a) => sum + (a.submittedQuestionCount || a.targetSetSize || 0),
        0
      ),
    [approvedList]
  );

  const earningsSummary = useMemo(() => {
    const perQ = user.ratePerQuestion || 0;
    const perChap = user.ratePerChapter || 0;
    const hasRate = perQ > 0 || perChap > 0;
    const sym = user.currency === "USD" ? "$" : "₹";
    let unpaid = 0;
    let paid = 0;
    for (const a of approvedList) {
      const qs = a.submittedQuestionCount || a.targetSetSize || 0;
      const amt = qs * perQ + perChap;
      if (a.payoutStatus === "paid") paid += amt;
      else unpaid += amt;
    }
    return { hasRate, sym, unpaid, paid, total: unpaid + paid };
  }, [user, approvedList]);

  return (
    <div className="flex flex-col gap-4">
      {/* Rejected-by-Admin Alert Banner */}
      {rejectedActiveCount > 0 && (
        <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-red-900">
          <div className="flex items-center gap-2">
            <MessageSquareWarning className="w-4 h-4 text-red-600 shrink-0" />
            <span>
              <strong>
                {rejectedActiveCount} chapter
                {rejectedActiveCount === 1 ? "" : "s"} sent back by Admin for
                revision.
              </strong>{" "}
              Check the red Admin comment on your highlighted chapter below,
              fix the issues, and re-submit.
            </span>
          </div>
        </div>
      )}

      {/* Contributor Work & Payout Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
        <div className="bg-white border border-slate-200 rounded-xl px-3.5 py-2.5">
          <div className="text-[10px] font-mono uppercase text-slate-500">
            Active Queue
          </div>
          <div className="text-lg font-bold text-slate-900 font-display tabular-nums">
            {activeAssignments.length}
          </div>
        </div>
        <div
          className={`bg-white border rounded-xl px-3.5 py-2.5 ${
            rejectedActiveCount > 0 ? "border-red-300 bg-red-50/40" : "border-slate-200"
          }`}
        >
          <div className="text-[10px] font-mono uppercase text-red-700">
            Needs Revision
          </div>
          <div className="text-lg font-bold text-red-700 font-display tabular-nums">
            {rejectedActiveCount}
          </div>
        </div>
        <div className="bg-white border border-amber-200 rounded-xl px-3.5 py-2.5">
          <div className="text-[10px] font-mono uppercase text-amber-700">
            Pending Review
          </div>
          <div className="text-lg font-bold text-amber-700 font-display tabular-nums">
            {pendingReviewList.length}
          </div>
        </div>
        <div className="bg-white border border-emerald-200 rounded-xl px-3.5 py-2.5">
          <div className="text-[10px] font-mono uppercase text-emerald-700">
            Approved Work
          </div>
          <div className="text-lg font-bold text-emerald-700 font-display tabular-nums">
            {approvedList.length}{" "}
            <span className="text-[11px] font-mono font-normal text-slate-500">
              ch ({approvedQuestionsTotal} Qs)
            </span>
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-3.5 py-2.5">
          <div className="text-[10px] font-mono uppercase text-slate-500 flex items-center gap-1">
            <Wallet className="w-3 h-3" />
            <span>Approved Payout</span>
          </div>
          {earningsSummary.hasRate ? (
            <div className="text-sm font-bold text-slate-900 font-mono tabular-nums mt-0.5">
              {earningsSummary.sym}
              {Math.round(earningsSummary.unpaid * 100) / 100}{" "}
              <span className="text-[10px] font-normal text-slate-500">
                due · {earningsSummary.sym}
                {Math.round(earningsSummary.paid * 100) / 100} paid
              </span>
            </div>
          ) : (
            <div className="text-[11px] text-slate-500 mt-1">
              Tracked by Admin
            </div>
          )}
        </div>
      </div>

      {/* Active Chapters & Create/Assign Chapter Bar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left 7 cols: Active Assigned Chapters */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-slate-800" />
              <h2 className="text-sm font-bold text-slate-900 font-display">
                {user.displayName}&apos;s Chapters ({activeAssignments.length}{" "}
                Active · {completedAssignments.length} Submitted)
              </h2>
            </div>
            <button
              type="button"
              onClick={() => {
                if (allUserTopics[0]) setIssueTopic(allUserTopics[0].topic);
                setShowIssueForm((v) => !v);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg cursor-pointer"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Chapter Gone Wrong? Request Fix</span>
            </button>
          </div>

          {sortedActiveAssignments.length === 0 ? (
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 flex flex-col gap-1">
              <span className="font-semibold text-slate-900">
                No active chapters in your queue yet.
              </span>
              <span>
                Use <strong>Create / Bulk Assign Chapters</strong> on the right
                to start any chapter, or wait for Admin to assign one. Once you
                submit a finished chapter, it is automatically removed from your
                active queue and sent to Admin for approval.
              </span>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {sortedActiveAssignments.map((a) => {
                const isSelected = a.id === selectedAssignmentId;
                const isDeleting = deletingAssignmentId === a.id;
                const isRejected = a.reviewStatus === "rejected";
                const subj = a.subject || getSubjectForTopic(a.topic, catalogChapters);
                const mathCode = getMathWorkOrderCode(
                  a.topic,
                  a.difficultyMode,
                  catalogChapters
                );
                return (
                  <div
                    key={a.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => onSelectAssignment(a)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectAssignment(a);
                      }
                    }}
                    className={`text-left p-3 rounded-lg border transition-colors cursor-pointer flex flex-col justify-between gap-2 ${
                      isSelected
                        ? isRejected
                          ? "border-red-600 bg-slate-900 text-white ring-2 ring-red-400/50"
                          : "border-slate-900 bg-slate-900 text-white"
                        : isRejected
                        ? "border-red-300 bg-red-50/70 hover:bg-red-50 text-slate-900"
                        : "border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-900"
                    }`}
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-col gap-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-1">
                            <span
                              className={`inline-block w-fit px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold ${
                                isSelected
                                  ? "bg-white/15 text-white"
                                  : subj === "Mathematics"
                                  ? "bg-indigo-50 text-indigo-800 border border-indigo-200"
                                  : "bg-slate-200/70 text-slate-700"
                              }`}
                            >
                              {mathCode || subj}
                            </span>
                            {isRejected && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono text-[10px] font-bold bg-red-600 text-white">
                                <RotateCcw className="w-2.5 h-2.5" />
                                REJECTED
                                {a.rejectionCount && a.rejectionCount > 1
                                  ? ` #${a.rejectionCount}`
                                  : ""}
                              </span>
                            )}
                          </div>
                          <span className="text-xs font-bold leading-snug">
                            {a.topic}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isSelected && (
                            <span className="text-[10px] font-mono uppercase opacity-80">
                              Selected
                            </span>
                          )}
                          {!isRejected && (
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={(e) => handleDeleteChapter(e, a)}
                              title={`Delete chapter "${a.topic}"`}
                              className={`p-1 rounded transition-colors cursor-pointer disabled:opacity-40 ${
                                isSelected
                                  ? "text-slate-300 hover:text-red-300 hover:bg-white/10"
                                  : "text-slate-400 hover:text-red-600 hover:bg-red-50"
                              }`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div
                        className={`text-[11px] font-mono mt-1.5 ${
                          isSelected ? "text-slate-300" : "text-slate-500"
                        }`}
                      >
                        {subj} · {a.difficultyMode} · Fixed {a.targetSetSize} Qs
                        · {a.languageMode}
                      </div>
                    </div>

                    {isRejected && (
                      <div
                        className={`rounded-md p-2 text-[11px] flex flex-col gap-1.5 ${
                          isSelected
                            ? "bg-red-950/80 border border-red-400/40 text-red-100"
                            : "bg-white border border-red-200 text-red-900"
                        }`}
                      >
                        <div>
                          <span className="font-bold">Admin Comment: </span>
                          {a.reviewComment || "Please review and resubmit."}
                        </div>
                        {a.completedArchiveId && onLoadArchiveToFix && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void onLoadArchiveToFix(a.completedArchiveId!, a);
                            }}
                            className="inline-flex items-center justify-center gap-1 w-fit px-2 py-1 text-[10px] font-semibold rounded bg-red-600 hover:bg-red-700 text-white cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Load Previous Work to Fix</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* My Submitted Work & Approval Status */}
          {completedAssignments.length > 0 && (
            <div className="pt-3 border-t border-slate-200 flex flex-col gap-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-bold text-slate-800 flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  My Submitted Work ({completedAssignments.length})
                </span>
                <span className="font-mono text-slate-500">
                  {pendingReviewList.length} Pending · {approvedList.length}{" "}
                  Approved
                </span>
              </div>
              <div className="max-h-44 overflow-y-auto divide-y divide-slate-100 border border-slate-200 rounded-lg bg-slate-50/50">
                {completedAssignments.map((c) => {
                  const isApproved = c.reviewStatus === "approved";
                  const qCount =
                    c.submittedQuestionCount || c.targetSetSize || 0;
                  return (
                    <div
                      key={c.id}
                      className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="flex flex-col gap-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-slate-900">
                            {c.topic}
                          </span>
                          <span className="font-mono text-slate-500">
                            ({c.difficultyMode} · {qCount} Qs
                            {c.completedQuestionRange
                              ? ` · ${c.completedQuestionRange}`
                              : ""}
                            )
                          </span>
                        </div>
                        {c.reviewComment && (
                          <span className="text-[10px] text-emerald-800">
                            Admin Note: {c.reviewComment}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {isApproved ? (
                          <>
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 font-mono text-[10px] font-bold">
                              <CheckCircle2 className="w-3 h-3" />
                              APPROVED
                            </span>
                            {c.payoutStatus === "paid" && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-900 text-white font-mono text-[10px] font-bold">
                                PAID
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-mono text-[10px] font-bold">
                            <Clock className="w-3 h-3" />
                            PENDING REVIEW
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* Right 5 cols: Create / Bulk Assign Chapters Card (Portal-Only Gemini/OpenAI) */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FolderPlus className="w-4 h-4 text-slate-800" />
              <h2 className="text-sm font-bold text-slate-900 font-display">
                Create / Bulk Assign Chapters
              </h2>
            </div>
            <div className="flex items-center gap-2">
              {availableCourses.length > 1 && (
                <select
                  value={effectiveCreateCourse}
                  onChange={(e) => handleSwitchCreateCourse(e.target.value)}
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
                {selectedTopics.length} / {visibleCreateTopics.length}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1 text-[11px]">
            {availableSubjects.map((subj) => {
              const count = getCatalogChaptersFor(
                effectiveCreateCourse,
                subj,
                catalogChapters
              ).length;
              const active = subj === effectiveCreateSubject;
              return (
                <button
                  key={subj}
                  type="button"
                  onClick={() => handleSwitchCreateSubject(subj)}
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

          <p className="text-xs text-slate-600 leading-relaxed">
            Pick one or multiple {effectiveCreateCourse}{" "}
            {effectiveCreateSubject} chapters and a fixed question count.
          </p>

          <form
            onSubmit={handleBulkCreateChapters}
            className="flex flex-col gap-2.5"
          >
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => setSelectedTopics([...visibleCreateTopics])}
                className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
              >
                All ({visibleCreateTopics.length})
              </button>
              {effectiveCreateCourse === "JEE Main" &&
              effectiveCreateSubject === "Mathematics" ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTopics([...MATHEMATICS_TOPICS.slice(0, 6)])
                    }
                    className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                  >
                    Algebra (1–6)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTopics([...MATHEMATICS_TOPICS.slice(6, 9)])
                    }
                    className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                  >
                    Calculus (7–9)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTopics([...MATHEMATICS_TOPICS.slice(9)])
                    }
                    className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                  >
                    Geom &amp; Stat (10–14)
                  </button>
                </>
              ) : effectiveCreateCourse === "JEE Main" &&
                effectiveCreateSubject === "Physics" ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTopics([...PHYSICS_TOPICS.slice(0, 10)])
                    }
                    className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                  >
                    Class 11
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedTopics([...PHYSICS_TOPICS.slice(10)])
                    }
                    className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
                  >
                    Class 12
                  </button>
                </>
              ) : null}
              <button
                type="button"
                onClick={() => setSelectedTopics([])}
                className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 cursor-pointer"
              >
                Clear
              </button>
            </div>

            <div className="max-h-40 overflow-y-auto border border-slate-200 rounded-lg bg-slate-50 p-1.5 grid grid-cols-1 sm:grid-cols-2 gap-1">
              {visibleCreateEntries.map((entry, idx) => {
                const t = entry.chapter;
                const checked = selectedTopics.includes(t);
                const workCode = getMathWorkOrderCode(
                  t,
                  newDiff,
                  catalogChapters
                );
                return (
                  <label
                    key={entry.id}
                    className={`flex items-center gap-1.5 px-2 py-1 rounded text-[11px] cursor-pointer transition-colors ${
                      checked
                        ? effectiveCreateSubject === "Mathematics"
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
                value={newDiff}
                onChange={(e) =>
                  handleChangeNewDiff(e.target.value as DifficultyMode)
                }
                className="px-2 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              >
                <option value="Easy">Easy</option>
                <option value="Medium">Medium</option>
                <option value="Hard">Hard</option>
                <option value="Mixed 20/60/20">Mixed 20/60/20</option>
              </select>
              <select
                value={newLang}
                onChange={(e) => setNewLang(e.target.value as LanguageMode)}
                className="px-2 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              >
                <option value="en">EN</option>
                <option value="en+hi">EN+HI</option>
              </select>
              <input
                type="number"
                min={1}
                max={200}
                value={newTargetSize}
                onChange={(e) => setNewTargetSize(e.target.value)}
                title="Fixed number of questions required per chapter before file generation"
                placeholder="Qs (e.g. 20)"
                className="px-2 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              />
            </div>

            <button
              type="submit"
              disabled={creatingChapter || selectedTopics.length === 0}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-lg cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span>
                {creatingChapter
                  ? "Adding Chapters..."
                  : selectedTopics.length === 0
                  ? `Select ${effectiveCreateSubject} Chapter(s) Above`
                  : `Add ${selectedTopics.length} ${effectiveCreateSubject} Chapter${
                      selectedTopics.length === 1 ? "" : "s"
                    } (Fixed ${newTargetSize || 20} Qs Each)`}
              </span>
            </button>
          </form>
        </section>
      </div>

      {/* Feedback Banner */}
      {panelFeedback && (
        <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5">
          {panelFeedback}
        </div>
      )}
      {panelError && (
        <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5">
          {panelError}
        </div>
      )}

      {/* Chapter Gone Wrong Request Form */}
      {showIssueForm && (
        <form
          onSubmit={handleSubmitIssue}
          className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 flex flex-col gap-3"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-amber-950">
              Request Admin Fix — Chapter Gone Wrong
            </h3>
            <button
              type="button"
              onClick={() => setShowIssueForm(false)}
              className="text-xs text-amber-800 hover:underline cursor-pointer"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-semibold text-amber-900">
                Affected Chapter
              </label>
              <select
                value={issueTopic}
                onChange={(e) =>
                  setIssueTopic(e.target.value as ApprovedTopic)
                }
                className="px-2.5 py-1.5 text-xs bg-white border border-amber-200 rounded-lg text-slate-900"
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
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-semibold text-amber-900">
                Issue Type
              </label>
              <select
                value={issueType}
                onChange={(e) => setIssueType(e.target.value as IssueType)}
                className="px-2.5 py-1.5 text-xs bg-white border border-amber-200 rounded-lg text-slate-900"
              >
                <option value="wrong_chapter">
                  Wrong chapter / PDF uploaded
                </option>
                <option value="reopen_completed">
                  Reopen completed chapter
                </option>
                <option value="reassign_topic">
                  Request different chapter
                </option>
                <option value="other">Other issue</option>
              </select>
            </div>

            <div className="flex flex-col gap-1">
              <label className="text-[11px] font-semibold text-amber-900">
                Correct Chapter (optional)
              </label>
              <select
                value={requestedTopic}
                onChange={(e) =>
                  setRequestedTopic(e.target.value as ApprovedTopic | "")
                }
                className="px-2.5 py-1.5 text-xs bg-white border border-amber-200 rounded-lg text-slate-900"
              >
                <option value="">Keep same / let Admin choose</option>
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
            </div>
          </div>

          <textarea
            rows={2}
            value={issueReason}
            onChange={(e) => setIssueReason(e.target.value)}
            required
            minLength={4}
            placeholder="Explain what went wrong (e.g., uploaded wrong chapter PDF by mistake, please reopen Thermodynamics so I can regenerate it)..."
            className="px-3 py-2 text-xs bg-white border border-amber-200 rounded-lg text-slate-900"
          />

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={submittingIssue}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg cursor-pointer"
            >
              {submittingIssue
                ? "Sending Request..."
                : "Send Chapter Request to Admin"}
            </button>
          </div>
        </form>
      )}

      {/* Contributor's Own Submitted Issue Requests Status */}
      {issueRequests.length > 0 && (
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-col gap-2">
          <div className="text-xs font-bold text-slate-900">
            My Chapter Requests ({issueRequests.length})
          </div>
          <div className="divide-y divide-slate-100">
            {issueRequests.slice(0, 5).map((r) => (
              <div
                key={r.id}
                className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-slate-900">
                    {r.topic}
                  </span>
                  <span className="text-slate-500"> — {r.reason}</span>
                  {r.adminNote && (
                    <span className="text-emerald-700 ml-2">
                      (Admin: {r.adminNote})
                    </span>
                  )}
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                    r.status === "pending"
                      ? "bg-amber-100 text-amber-900"
                      : "bg-emerald-100 text-emerald-900"
                  }`}
                >
                  {r.status.replace(/_/g, " ").toUpperCase()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
