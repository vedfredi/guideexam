import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Download,
  ExternalLink,
  IndianRupee,
  MessageSquareWarning,
  RotateCcw,
  Save,
  Search,
  Wallet,
  XCircle,
} from "lucide-react";
import {
  getCourseForTopic,
  getMathWorkOrderCode,
  getSubjectForTopic,
} from "../data/physicsPresets";
import {
  CatalogChapter,
  GeneratedArchiveSummary,
  PayoutCurrency,
  SafePortalUser,
  TopicAssignment,
} from "../types/portalAuth";
import {
  approveSubmittedAssignmentInDb,
  markAssignmentsPaidInDb,
  recordActivityLogInDb,
  rejectSubmittedAssignmentInDb,
  updateUserPayoutRatesInDb,
} from "../services/firestorePortal";

interface AdminWorkReviewPayoutCardProps {
  currentUser: SafePortalUser;
  users: SafePortalUser[];
  assignments: TopicAssignment[];
  archives: GeneratedArchiveSummary[];
  catalogChapters: CatalogChapter[];
  onDownloadArchive: (
    archiveId: string,
    mode: "xlsx" | "zip" | "both" | "load"
  ) => Promise<void> | void;
  onRefreshAdminData?: () => Promise<void> | void;
}

type ReviewFilterTab = "pending" | "approved" | "rejected" | "all";

function getAssignmentQuestionCount(
  a: TopicAssignment,
  archives: GeneratedArchiveSummary[]
): number {
  if (typeof a.submittedQuestionCount === "number" && a.submittedQuestionCount > 0) {
    return a.submittedQuestionCount;
  }
  if (a.completedArchiveId) {
    const matched = archives.find((arch) => arch.id === a.completedArchiveId);
    if (matched && matched.uniqueQuestionCount > 0) {
      return matched.uniqueQuestionCount;
    }
  }
  return a.targetSetSize || 0;
}

function getEffectiveReviewState(
  a: TopicAssignment
): "pending_review" | "approved" | "rejected" | "active" {
  if (a.status === "completed") {
    if (a.reviewStatus === "approved") return "approved";
    return "pending_review";
  }
  if (a.reviewStatus === "rejected") return "rejected";
  return "active";
}

function formatMoney(amount: number, currency: PayoutCurrency = "INR"): string {
  const sym = currency === "USD" ? "$" : "₹";
  const rounded = Math.round(amount * 100) / 100;
  return `${sym}${rounded.toLocaleString(currency === "INR" ? "en-IN" : "en-US", {
    minimumFractionDigits: rounded % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export const AdminWorkReviewPayoutCard: React.FC<
  AdminWorkReviewPayoutCardProps
> = ({
  currentUser,
  users,
  assignments,
  archives,
  catalogChapters,
  onDownloadArchive,
  onRefreshAdminData,
}) => {
  const [sectionTab, setSectionTab] = useState<"review" | "payouts">("review");
  const [reviewFilter, setReviewFilter] = useState<ReviewFilterTab>("pending");
  const [searchTerm, setSearchTerm] = useState("");
  const [userFilter, setUserFilter] = useState<string>("__ALL__");

  // Comment box state per assignmentId
  const [comments, setComments] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Per-user inline editable rate inputs
  const [rateEdits, setRateEdits] = useState<
    Record<
      string,
      { perQ: string; perChap: string; currency: PayoutCurrency }
    >
  >({});
  const [savingRateUid, setSavingRateUid] = useState<string | null>(null);
  const [payingUid, setPayingUid] = useState<string | null>(null);

  const contributors = useMemo(
    () => users.filter((u) => u.role === "contributor"),
    [users]
  );

  // Include all users who have submitted work even if promoted later
  const reviewableItems = useMemo(() => {
    return assignments
      .filter((a) => {
        const st = getEffectiveReviewState(a);
        return st === "pending_review" || st === "approved" || st === "rejected";
      })
      .sort((a, b) => {
        const tA = a.completedAt || a.reviewedAt || a.assignedAt;
        const tB = b.completedAt || b.reviewedAt || b.assignedAt;
        return tB.localeCompare(tA);
      });
  }, [assignments]);

  const counts = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    for (const a of reviewableItems) {
      const st = getEffectiveReviewState(a);
      if (st === "pending_review") pending++;
      else if (st === "approved") approved++;
      else if (st === "rejected") rejected++;
    }
    return { pending, approved, rejected, total: reviewableItems.length };
  }, [reviewableItems]);

  const filteredReviewItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return reviewableItems.filter((a) => {
      const st = getEffectiveReviewState(a);
      if (reviewFilter === "pending" && st !== "pending_review") return false;
      if (reviewFilter === "approved" && st !== "approved") return false;
      if (reviewFilter === "rejected" && st !== "rejected") return false;
      if (userFilter !== "__ALL__" && a.userId !== userFilter) return false;
      if (q) {
        const hay = `${a.displayName} ${a.username} ${a.course || ""} ${
          a.subject || ""
        } ${a.topic} ${a.difficultyMode} ${a.completedQuestionRange || ""} ${
          a.reviewComment || ""
        }`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [reviewableItems, reviewFilter, userFilter, searchTerm]);

  // Per-contributor work & payout ledger
  const payoutRows = useMemo(() => {
    // Combine all contributors plus any user present in assignments
    const userMap = new Map<string, SafePortalUser>();
    for (const u of contributors) {
      userMap.set(u.id, u);
    }
    for (const a of assignments) {
      if (!userMap.has(a.userId)) {
        const found = users.find((u) => u.id === a.userId);
        if (found) {
          userMap.set(found.id, found);
        } else {
          userMap.set(a.userId, {
            id: a.userId,
            username: a.username,
            displayName: a.displayName,
            role: "contributor",
            telegramLinkCode: "",
            active: true,
            createdAt: a.assignedAt,
          });
        }
      }
    }

    return Array.from(userMap.values()).map((u) => {
      const userAssignments = assignments.filter((a) => a.userId === u.id);
      const pendingItems = userAssignments.filter(
        (a) => getEffectiveReviewState(a) === "pending_review"
      );
      const approvedItems = userAssignments.filter(
        (a) => getEffectiveReviewState(a) === "approved"
      );
      const rejectedItems = userAssignments.filter(
        (a) => getEffectiveReviewState(a) === "rejected"
      );
      const activeItems = userAssignments.filter((a) => a.status === "assigned");

      const pendingQs = pendingItems.reduce(
        (sum, a) => sum + getAssignmentQuestionCount(a, archives),
        0
      );
      const approvedQs = approvedItems.reduce(
        (sum, a) => sum + getAssignmentQuestionCount(a, archives),
        0
      );

      const unpaidApprovedItems = approvedItems.filter(
        (a) => a.payoutStatus !== "paid"
      );
      const paidApprovedItems = approvedItems.filter(
        (a) => a.payoutStatus === "paid"
      );

      const unpaidQs = unpaidApprovedItems.reduce(
        (sum, a) => sum + getAssignmentQuestionCount(a, archives),
        0
      );
      const paidQs = paidApprovedItems.reduce(
        (sum, a) => sum + getAssignmentQuestionCount(a, archives),
        0
      );

      const ratePerQ = u.ratePerQuestion || 0;
      const ratePerChap = u.ratePerChapter || 0;
      const currency: PayoutCurrency = u.currency === "USD" ? "USD" : "INR";

      const unpaidAmount =
        unpaidQs * ratePerQ + unpaidApprovedItems.length * ratePerChap;
      const paidAmount =
        paidQs * ratePerQ + paidApprovedItems.length * ratePerChap;
      const totalEarned = unpaidAmount + paidAmount;

      return {
        user: u,
        currency,
        ratePerQ,
        ratePerChap,
        activeCount: activeItems.length,
        pendingChapters: pendingItems.length,
        pendingQs,
        approvedChapters: approvedItems.length,
        approvedQs,
        rejectedCount: rejectedItems.length,
        unpaidApprovedIds: unpaidApprovedItems.map((a) => a.id),
        unpaidChapters: unpaidApprovedItems.length,
        unpaidQs,
        unpaidAmount,
        paidAmount,
        totalEarned,
      };
    });
  }, [contributors, users, assignments, archives]);

  const totalPayoutSummary = useMemo(() => {
    let totalApprovedChaps = 0;
    let totalApprovedQs = 0;
    let totalUnpaidInr = 0;
    let totalPaidInr = 0;
    let totalUnpaidUsd = 0;
    let totalPaidUsd = 0;

    for (const row of payoutRows) {
      totalApprovedChaps += row.approvedChapters;
      totalApprovedQs += row.approvedQs;
      if (row.currency === "USD") {
        totalUnpaidUsd += row.unpaidAmount;
        totalPaidUsd += row.paidAmount;
      } else {
        totalUnpaidInr += row.unpaidAmount;
        totalPaidInr += row.paidAmount;
      }
    }
    return {
      totalApprovedChaps,
      totalApprovedQs,
      totalUnpaidInr,
      totalPaidInr,
      totalUnpaidUsd,
      totalPaidUsd,
    };
  }, [payoutRows]);

  const getRateDraft = (u: SafePortalUser) => {
    return (
      rateEdits[u.id] || {
        perQ: String(u.ratePerQuestion ?? 0),
        perChap: String(u.ratePerChapter ?? 0),
        currency: (u.currency === "USD" ? "USD" : "INR") as PayoutCurrency,
      }
    );
  };

  const handleSaveUserRate = async (u: SafePortalUser) => {
    const draft = getRateDraft(u);
    const perQ = Math.max(0, parseFloat(draft.perQ) || 0);
    const perChap = Math.max(0, parseFloat(draft.perChap) || 0);
    setNotice(null);
    setError(null);
    setSavingRateUid(u.id);
    try {
      await updateUserPayoutRatesInDb({
        targetUserId: u.id,
        ratePerQuestion: perQ,
        ratePerChapter: perChap,
        currency: draft.currency,
      });
      void recordActivityLogInDb({
        user: currentUser,
        action: "payout_updated",
        summary: `Updated pay rate for ${u.displayName} (@${u.username})`,
        details: `${formatMoney(perQ, draft.currency)}/Q · ${formatMoney(
          perChap,
          draft.currency
        )}/chapter`,
      }).catch(() => {});
      setNotice(
        `Saved pay rate for ${u.displayName}: ${formatMoney(
          perQ,
          draft.currency
        )}/Q and ${formatMoney(perChap, draft.currency)}/chapter.`
      );
      await onRefreshAdminData?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to save pay rate.");
    } finally {
      setSavingRateUid(null);
    }
  };

  const handleApprove = async (a: TopicAssignment) => {
    setNotice(null);
    setError(null);
    setBusyId(a.id);
    const note = (comments[a.id] || "").trim();
    try {
      await approveSubmittedAssignmentInDb({
        assignmentId: a.id,
        adminUsername: currentUser.username,
        comment: note,
      });
      const qCount = getAssignmentQuestionCount(a, archives);
      void recordActivityLogInDb({
        user: currentUser,
        action: "work_approved",
        chapter: a.topic,
        summary: `Approved "${a.topic}" (${qCount} Qs) submitted by ${a.displayName} (@${a.username})`,
        details: note || undefined,
      }).catch(() => {});
      setComments((prev) => ({ ...prev, [a.id]: "" }));
      setNotice(
        `Approved "${a.topic}" (${qCount} Qs) for ${a.displayName}. Added to their payable work ledger.`
      );
      await onRefreshAdminData?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Approval failed.");
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (a: TopicAssignment) => {
    const reason = (comments[a.id] || "").trim();
    if (reason.length < 3) {
      setError(
        `Enter a comment explaining what needs fixing before rejecting "${a.topic}".`
      );
      return;
    }
    setNotice(null);
    setError(null);
    setBusyId(a.id);
    try {
      await rejectSubmittedAssignmentInDb({
        assignmentId: a.id,
        adminUsername: currentUser.username,
        comment: reason,
      });
      void recordActivityLogInDb({
        user: currentUser,
        action: "work_rejected",
        chapter: a.topic,
        summary: `Rejected "${a.topic}" and sent back to ${a.displayName} (@${a.username})`,
        details: reason,
      }).catch(() => {});
      setComments((prev) => ({ ...prev, [a.id]: "" }));
      setNotice(
        `Rejected "${a.topic}" and sent it back to ${a.displayName}'s Active Chapters queue with your comment.`
      );
      await onRefreshAdminData?.();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Rejection failed.");
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkItemPaidToggle = async (a: TopicAssignment) => {
    setNotice(null);
    setError(null);
    setBusyId(a.id);
    const nextStatus = a.payoutStatus === "paid" ? "unpaid" : "paid";
    try {
      await markAssignmentsPaidInDb([a.id], nextStatus);
      void recordActivityLogInDb({
        user: currentUser,
        action: "payout_updated",
        chapter: a.topic,
        summary: `Marked "${a.topic}" by ${a.displayName} as ${nextStatus.toUpperCase()}`,
      }).catch(() => {});
      setNotice(
        `Marked "${a.topic}" (${a.displayName}) as ${nextStatus.toUpperCase()}.`
      );
      await onRefreshAdminData?.();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Could not update payout status."
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkUserAllPaid = async (row: (typeof payoutRows)[number]) => {
    if (row.unpaidApprovedIds.length === 0) return;
    setNotice(null);
    setError(null);
    setPayingUid(row.user.id);
    try {
      const updated = await markAssignmentsPaidInDb(
        row.unpaidApprovedIds,
        "paid"
      );
      void recordActivityLogInDb({
        user: currentUser,
        action: "payout_updated",
        summary: `Settled ${updated} approved chapter(s) for ${row.user.displayName} (@${row.user.username})`,
        details: `Paid ${formatMoney(row.unpaidAmount, row.currency)} (${row.unpaidQs} Qs)`,
      }).catch(() => {});
      setNotice(
        `Marked ${updated} approved chapter(s) for ${row.user.displayName} as PAID (${formatMoney(
          row.unpaidAmount,
          row.currency
        )}).`
      );
      await onRefreshAdminData?.();
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Failed to mark chapters as paid."
      );
    } finally {
      setPayingUid(null);
    }
  };

  const handleExportPayoutCsv = () => {
    const header = [
      "Contributor",
      "Username",
      "Currency",
      "Rate_Per_Question",
      "Rate_Per_Chapter",
      "Pending_Chapters",
      "Pending_Questions",
      "Approved_Chapters",
      "Approved_Questions",
      "Sent_Back_Revisions",
      "Unpaid_Approved_Chapters",
      "Unpaid_Approved_Questions",
      "Unpaid_Amount",
      "Paid_Amount",
      "Total_Approved_Amount",
    ];
    const escapeCsv = (val: string | number) => {
      let s = String(val);
      if (typeof val === "string" && /^[=+\-@\t\r]/.test(s)) {
        s = `'${s}`;
      }
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [header.join(",")];
    for (const r of payoutRows) {
      lines.push(
        [
          r.user.displayName,
          `@${r.user.username}`,
          r.currency,
          r.ratePerQ,
          r.ratePerChap,
          r.pendingChapters,
          r.pendingQs,
          r.approvedChapters,
          r.approvedQs,
          r.rejectedCount,
          r.unpaidChapters,
          r.unpaidQs,
          Math.round(r.unpaidAmount * 100) / 100,
          Math.round(r.paidAmount * 100) / 100,
          Math.round(r.totalEarned * 100) / 100,
        ]
          .map(escapeCsv)
          .join(",")
      );
    }
    const blob = new Blob([lines.join("\n")], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `contributor_work_payouts_${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      {/* Header & Top-Level Switcher */}
      <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="w-4 h-4 text-slate-900" />
          <div>
            <h2 className="text-sm font-bold text-slate-900 font-display">
              Submitted Work Review &amp; Contributor Payouts
            </h2>
            <p className="text-[11px] text-slate-500">
              Review every submitted chapter (Approve for payout or Reject with
              comment to send back to the operator) and track per-user earnings.
            </p>
          </div>
        </div>

        <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setSectionTab("review")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold cursor-pointer transition-colors ${
              sectionTab === "review"
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>
              Work Review Queue
              {counts.pending > 0 ? ` (${counts.pending} Pending)` : ""}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSectionTab("payouts")}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md font-semibold cursor-pointer transition-colors ${
              sectionTab === "payouts"
                ? "bg-emerald-700 text-white"
                : "text-slate-600 hover:text-slate-900"
            }`}
          >
            <Wallet className="w-3.5 h-3.5" />
            <span>Completed Work &amp; Payouts</span>
          </button>
        </div>
      </div>

      {/* Notices */}
      {(notice || error) && (
        <div className="px-5 pt-3 flex flex-col gap-2">
          {notice && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3.5 py-2 flex items-center justify-between">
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
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3.5 py-2 flex items-center justify-between">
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

      {/* TAB 1: WORK REVIEW QUEUE */}
      {sectionTab === "review" && (
        <div className="flex flex-col">
          {/* Sub-filters */}
          <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2.5">
            <div className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
              {(
                [
                  ["pending", `Pending Review (${counts.pending})`],
                  ["approved", `Approved (${counts.approved})`],
                  ["rejected", `Sent Back (${counts.rejected})`],
                  ["all", `All (${counts.total})`],
                ] as Array<[ReviewFilterTab, string]>
              ).map(([tabKey, label]) => (
                <button
                  key={tabKey}
                  type="button"
                  onClick={() => setReviewFilter(tabKey)}
                  className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-colors ${
                    reviewFilter === tabKey
                      ? tabKey === "pending"
                        ? "bg-amber-600 text-white"
                        : tabKey === "approved"
                        ? "bg-emerald-700 text-white"
                        : tabKey === "rejected"
                        ? "bg-red-600 text-white"
                        : "bg-slate-900 text-white"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search user, chapter, note..."
                  className="pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 w-48"
                />
              </div>
              <select
                value={userFilter}
                onChange={(e) => setUserFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              >
                <option value="__ALL__">All Team Operators</option>
                {payoutRows.map((r) => (
                  <option key={r.user.id} value={r.user.id}>
                    {r.user.displayName} (@{r.user.username})
                  </option>
                ))}
              </select>
            </div>
          </div>

          {filteredReviewItems.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              {reviewFilter === "pending"
                ? "No chapters waiting for review right now. Whenever a contributor finishes and submits a chapter, it disappears from their active list and lands right here for your approval."
                : "No submissions match this filter."}
            </div>
          ) : (
            <div className="divide-y divide-slate-200 max-h-[520px] overflow-y-auto">
              {filteredReviewItems.map((a) => {
                const st = getEffectiveReviewState(a);
                const qCount = getAssignmentQuestionCount(a, archives);
                const course = a.course || getCourseForTopic(a.topic, catalogChapters);
                const subj = a.subject || getSubjectForTopic(a.topic, catalogChapters);
                const code = getMathWorkOrderCode(
                  a.topic,
                  a.difficultyMode,
                  catalogChapters
                );
                const linkedArchive = a.completedArchiveId
                  ? archives.find((arch) => arch.id === a.completedArchiveId)
                  : undefined;
                const isBusy = busyId === a.id;

                return (
                  <div
                    key={a.id}
                    className={`p-4 flex flex-col gap-3 ${
                      st === "pending_review"
                        ? "bg-amber-50/25"
                        : st === "rejected"
                        ? "bg-red-50/20"
                        : "bg-white"
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex flex-col gap-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span className="font-bold text-slate-900">
                            {a.displayName}
                          </span>
                          <span className="font-mono text-[11px] text-slate-500">
                            @{a.username}
                          </span>
                          <span className="text-slate-300">·</span>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 font-mono text-[10px] font-semibold">
                            {code || `${course} · ${subj}`}
                          </span>
                          <span className="font-bold text-slate-900">
                            {a.topic}
                          </span>
                          <span className="font-mono text-[11px] text-slate-600">
                            ({a.difficultyMode} · {qCount} Qs
                            {a.completedQuestionRange
                              ? ` · ${a.completedQuestionRange}`
                              : ""}
                            )
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                          {st === "pending_review" && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-mono text-[10px] font-bold">
                              <Clock className="w-3 h-3" />
                              PENDING REVIEW
                            </span>
                          )}
                          {st === "approved" && (
                            <>
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 font-mono text-[10px] font-bold">
                                <CheckCircle2 className="w-3 h-3" />
                                APPROVED
                              </span>
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded font-mono text-[10px] font-bold ${
                                  a.payoutStatus === "paid"
                                    ? "bg-slate-900 text-white"
                                    : "bg-sky-50 text-sky-800 border border-sky-200"
                                }`}
                              >
                                {a.payoutStatus === "paid" ? "PAID" : "UNPAID"}
                              </span>
                            </>
                          )}
                          {st === "rejected" && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-100 text-red-800 font-mono text-[10px] font-bold">
                              <XCircle className="w-3 h-3" />
                              SENT BACK TO OPERATOR
                            </span>
                          )}
                          {typeof a.rejectionCount === "number" &&
                            a.rejectionCount > 0 && (
                              <span className="font-mono text-[10px] text-amber-800">
                                Revision #{a.rejectionCount}
                              </span>
                            )}
                          {a.completedAt && (
                            <span className="font-mono">
                              Submitted{" "}
                              {new Date(a.completedAt).toLocaleString()}
                            </span>
                          )}
                          {a.reviewedAt && a.reviewedBy && (
                            <span className="font-mono">
                              · Reviewed by @{a.reviewedBy} on{" "}
                              {new Date(a.reviewedAt).toLocaleString()}
                            </span>
                          )}
                        </div>

                        {a.reviewComment && (
                          <div
                            className={`mt-1 text-xs rounded-lg px-3 py-1.5 border ${
                              st === "rejected"
                                ? "bg-red-50 border-red-200 text-red-900"
                                : "bg-slate-50 border-slate-200 text-slate-700"
                            }`}
                          >
                            <span className="font-semibold">
                              {st === "rejected"
                                ? "Rejection Comment: "
                                : st === "pending_review"
                                ? "Previous Rejection Note: "
                                : "Admin Note: "}
                            </span>
                            {a.reviewComment}
                          </div>
                        )}
                      </div>

                      {/* Inspect / Download Buttons */}
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {linkedArchive && (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                void onDownloadArchive(linkedArchive.id, "load")
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                              title="Open submitted questions inside the Ingestion & Grid tab to verify quality"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>Inspect in Grid</span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void onDownloadArchive(linkedArchive.id, "both")
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md cursor-pointer"
                              title="Download matching .xlsx + .zip"
                            >
                              <Download className="w-3 h-3" />
                              <span>.xlsx + .zip</span>
                            </button>
                          </>
                        )}
                        {st === "approved" && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleMarkItemPaidToggle(a)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold rounded-md cursor-pointer disabled:opacity-40 ${
                              a.payoutStatus === "paid"
                                ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                                : "bg-emerald-700 text-white hover:bg-emerald-800"
                            }`}
                          >
                            <IndianRupee className="w-3 h-3" />
                            <span>
                              {a.payoutStatus === "paid"
                                ? "Mark Unpaid"
                                : "Mark Paid"}
                            </span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Approve / Reject Controls */}
                    {(st === "pending_review" || st === "approved") && (
                      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                        <input
                          type="text"
                          value={comments[a.id] || ""}
                          onChange={(e) =>
                            setComments((prev) => ({
                              ...prev,
                              [a.id]: e.target.value,
                            }))
                          }
                          placeholder={
                            st === "pending_review"
                              ? "Comment for operator (required if rejecting, optional if approving)..."
                              : "Enter reason if sending this approved work back for revision..."
                          }
                          className="flex-1 min-w-[240px] px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900"
                        />
                        {st === "pending_review" && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleApprove(a)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-40 rounded-lg cursor-pointer"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{isBusy ? "Saving..." : "Approve Work"}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleReject(a)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 disabled:opacity-40 rounded-lg cursor-pointer"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>
                            {st === "pending_review"
                              ? "Reject & Send Back"
                              : "Send Back with Comment"}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: PER-USER COMPLETED WORK & PAYOUT LEDGER */}
      {sectionTab === "payouts" && (
        <div className="flex flex-col">
          {/* Totals Summary Bar */}
          <div className="px-5 py-3 border-b border-slate-200 bg-slate-50/50 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <div>
                <span className="text-slate-500">Total Approved Work: </span>
                <strong className="text-slate-900 font-mono">
                  {totalPayoutSummary.totalApprovedChaps} chapters ·{" "}
                  {totalPayoutSummary.totalApprovedQs} Qs
                </strong>
              </div>
              <div>
                <span className="text-slate-500">Unpaid Payable: </span>
                <strong className="text-emerald-700 font-mono">
                  {formatMoney(totalPayoutSummary.totalUnpaidInr, "INR")}
                  {totalPayoutSummary.totalUnpaidUsd > 0
                    ? ` + ${formatMoney(totalPayoutSummary.totalUnpaidUsd, "USD")}`
                    : ""}
                </strong>
              </div>
              <div>
                <span className="text-slate-500">Already Paid: </span>
                <strong className="text-slate-800 font-mono">
                  {formatMoney(totalPayoutSummary.totalPaidInr, "INR")}
                  {totalPayoutSummary.totalPaidUsd > 0
                    ? ` + ${formatMoney(totalPayoutSummary.totalPaidUsd, "USD")}`
                    : ""}
                </strong>
              </div>
            </div>

            <button
              type="button"
              onClick={handleExportPayoutCsv}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Payout CSV</span>
            </button>
          </div>

          {payoutRows.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No team contributors yet. Once operators sign in and submit work,
              their approved chapters, questions, pay rates, and payable balances
              appear here automatically.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-900 text-white font-mono text-[11px]">
                    <th className="py-2.5 px-4">Team Operator</th>
                    <th className="py-2.5 px-4">Work Breakdown</th>
                    <th className="py-2.5 px-4">Pay Rate (Per Q / Per Chapter)</th>
                    <th className="py-2.5 px-4">Payable (Approved)</th>
                    <th className="py-2.5 px-4 text-right">Settlement</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {payoutRows.map((row) => {
                    const draft = getRateDraft(row.user);
                    const isSavingRate = savingRateUid === row.user.id;
                    const isPaying = payingUid === row.user.id;
                    return (
                      <tr
                        key={row.user.id}
                        className="hover:bg-slate-50 align-middle"
                      >
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="font-bold text-slate-900">
                            {row.user.displayName}
                          </div>
                          <div className="font-mono text-[11px] text-slate-500">
                            @{row.user.username}
                          </div>
                        </td>

                        <td className="py-3 px-4">
                          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                              Approved: {row.approvedChapters} ch ·{" "}
                              {row.approvedQs} Qs
                            </span>
                            {row.pendingChapters > 0 && (
                              <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 font-semibold">
                                Pending: {row.pendingChapters} ch ·{" "}
                                {row.pendingQs} Qs
                              </span>
                            )}
                            {row.rejectedCount > 0 && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-50 text-red-800 border border-red-200 font-semibold">
                                <MessageSquareWarning className="w-3 h-3" />
                                Sent Back: {row.rejectedCount}
                              </span>
                            )}
                            <span className="text-slate-500">
                              Active: {row.activeCount}
                            </span>
                          </div>
                        </td>

                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <select
                              value={draft.currency}
                              onChange={(e) =>
                                setRateEdits((prev) => ({
                                  ...prev,
                                  [row.user.id]: {
                                    ...draft,
                                    currency: e.target.value as PayoutCurrency,
                                  },
                                }))
                              }
                              className="px-1.5 py-1 text-[11px] font-mono bg-white border border-slate-200 rounded"
                            >
                              <option value="INR">₹ INR</option>
                              <option value="USD">$ USD</option>
                            </select>
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                min={0}
                                step="any"
                                value={draft.perQ}
                                onChange={(e) =>
                                  setRateEdits((prev) => ({
                                    ...prev,
                                    [row.user.id]: {
                                      ...draft,
                                      perQ: e.target.value,
                                    },
                                  }))
                                }
                                title="Amount per approved question"
                                className="w-16 px-2 py-1 text-[11px] font-mono bg-white border border-slate-200 rounded"
                              />
                              <span className="text-[10px] text-slate-500">
                                /Q
                              </span>
                            </div>
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                min={0}
                                step="any"
                                value={draft.perChap}
                                onChange={(e) =>
                                  setRateEdits((prev) => ({
                                    ...prev,
                                    [row.user.id]: {
                                      ...draft,
                                      perChap: e.target.value,
                                    },
                                  }))
                                }
                                title="Flat amount per approved chapter"
                                className="w-16 px-2 py-1 text-[11px] font-mono bg-white border border-slate-200 rounded"
                              />
                              <span className="text-[10px] text-slate-500">
                                /Ch
                              </span>
                            </div>
                            <button
                              type="button"
                              disabled={isSavingRate}
                              onClick={() => void handleSaveUserRate(row.user)}
                              className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded cursor-pointer"
                              title="Save pay rates for this contributor"
                            >
                              <Save className="w-3 h-3" />
                              <span>{isSavingRate ? "..." : "Save"}</span>
                            </button>
                          </div>
                        </td>

                        <td className="py-3 px-4 font-mono whitespace-nowrap">
                          <div className="font-bold text-emerald-700 text-xs">
                            Due: {formatMoney(row.unpaidAmount, row.currency)}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            Paid: {formatMoney(row.paidAmount, row.currency)} ·
                            Total: {formatMoney(row.totalEarned, row.currency)}
                          </div>
                        </td>

                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          {row.unpaidApprovedIds.length > 0 ? (
                            <button
                              type="button"
                              disabled={isPaying}
                              onClick={() => void handleMarkUserAllPaid(row)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[11px] font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-40 rounded-md cursor-pointer"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>
                                {isPaying
                                  ? "Updating..."
                                  : `Mark ${row.unpaidChapters} Paid`}
                              </span>
                            </button>
                          ) : (
                            <span className="text-[11px] font-mono text-slate-400">
                              {row.approvedChapters > 0
                                ? "All Settled"
                                : "No Approved Work"}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
