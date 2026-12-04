import React, { useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  FolderPlus,
  Trash2,
} from "lucide-react";
import {
  APPROVED_TOPICS,
  ApprovedTopic,
  DifficultyMode,
  LanguageMode,
} from "../data/physicsPresets";
import {
  ChapterIssueRequest,
  IssueType,
  SafePortalUser,
  TopicAssignment,
} from "../types/portalAuth";

interface ContributorPanelProps {
  user: SafePortalUser;
  activeAssignments: TopicAssignment[];
  completedAssignments: TopicAssignment[];
  issueRequests: ChapterIssueRequest[];
  selectedAssignmentId: string;
  defaultTargetSetSize: number;
  onSelectAssignment: (assignment: TopicAssignment) => void;
  onAssignmentDeleted?: (deletedId: string) => void;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onRefreshMe: () => Promise<void>;
}

export const ContributorPanel: React.FC<ContributorPanelProps> = ({
  user,
  activeAssignments,
  completedAssignments,
  issueRequests,
  selectedAssignmentId,
  defaultTargetSetSize,
  onSelectAssignment,
  onAssignmentDeleted,
  authFetch,
  onRefreshMe,
}) => {
  // Create / Bulk Self-Assign Chapters state
  const [selectedTopics, setSelectedTopics] = useState<ApprovedTopic[]>([
    "Kinematics",
  ]);
  const [newDiff, setNewDiff] = useState<DifficultyMode>("Easy");
  const [newLang, setNewLang] = useState<LanguageMode>("en");
  const [newTargetSize, setNewTargetSize] = useState<string>(
    String(defaultTargetSetSize || 20)
  );
  const [creatingChapter, setCreatingChapter] = useState(false);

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
      setPanelError("Select at least one Physics chapter to add.");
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
      const res = await authFetch("/api/assignments/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topics: selectedTopics,
          difficultyMode: newDiff,
          languageMode: newLang,
          targetSetSize: targetQty,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Could not assign selected chapters.");
      }
      const skippedMsg =
        Array.isArray(data.skipped) && data.skipped.length > 0
          ? ` (${data.skipped.length} already active skipped.)`
          : "";
      setPanelFeedback(
        `Added ${data.createdCount} chapter(s) (${newDiff} · Fixed ${targetQty} Questions each).${skippedMsg} Select a chapter on the left and upload PDFs/images until all ${targetQty} questions are collected.`
      );
      await onRefreshMe();
      if (Array.isArray(data.assignments) && data.assignments.length > 0) {
        onSelectAssignment(data.assignments[0] as TopicAssignment);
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
      const res = await authFetch(`/api/assignments/${assignment.id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Could not delete chapter.");
      }
      setPanelFeedback(
        `Deleted chapter "${assignment.topic}" (${assignment.difficultyMode} · ${assignment.targetSetSize} Qs).`
      );
      onAssignmentDeleted?.(assignment.id);
      await onRefreshMe();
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
      const res = await authFetch("/api/issue-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assignmentId: matched?.id,
          topic: issueTopic,
          issueType,
          requestedTopic: requestedTopic || undefined,
          reason: issueReason.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to send request.");
      setIssueReason("");
      setRequestedTopic("");
      setPanelFeedback(
        "Request sent to Admin. Once Admin reopens or reassigns your chapter, it will appear in your Active Chapters."
      );
      setShowIssueForm(false);
      await onRefreshMe();
    } catch (err: unknown) {
      setPanelError(
        err instanceof Error ? err.message : "Could not submit request."
      );
    } finally {
      setSubmittingIssue(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Active Chapters & Create/Assign Chapter Bar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left 7 cols: Active Assigned Chapters */}
        <section className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-slate-800" />
              <h2 className="text-sm font-bold text-slate-900 font-display">
                {user.displayName}&apos;s Chapters ({activeAssignments.length}{" "}
                Active · {completedAssignments.length} Done &amp; Removed)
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

          {activeAssignments.length === 0 ? (
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 flex flex-col gap-1">
              <span className="font-semibold text-slate-900">
                No active chapters in your queue yet.
              </span>
              <span>
                Use <strong>Create / Assign Chapter</strong> on the right to
                start a Physics chapter (with a fixed target question count), or
                wait for Admin to assign one. Completed chapters are
                automatically removed once their exact question set is
                generated.
              </span>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {activeAssignments.map((a) => {
                const isSelected = a.id === selectedAssignmentId;
                const isDeleting = deletingAssignmentId === a.id;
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
                    className={`text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                      isSelected
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-900"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-bold leading-snug">
                        {a.topic}
                      </span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {isSelected && (
                          <span className="text-[10px] font-mono uppercase opacity-80">
                            Selected
                          </span>
                        )}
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
                      </div>
                    </div>
                    <div
                      className={`text-[11px] font-mono mt-1 ${
                        isSelected ? "text-slate-300" : "text-slate-500"
                      }`}
                    >
                      {a.difficultyMode} · Fixed {a.targetSetSize} Qs ·{" "}
                      {a.languageMode}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {completedAssignments.length > 0 && (
            <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span className="font-semibold text-slate-700">
                Completed &amp; Removed:
              </span>
              {completedAssignments.slice(0, 6).map((c) => (
                <span
                  key={c.id}
                  className="px-2 py-0.5 bg-emerald-50 text-emerald-800 border border-emerald-200 rounded font-mono"
                >
                  {c.topic}
                  {c.completedQuestionRange
                    ? ` (${c.completedQuestionRange})`
                    : ""}
                </span>
              ))}
            </div>
          )}
        </section>

        {/* Right 5 cols: Create / Bulk Assign Chapters Card (Portal-Only Gemini/OpenAI) */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FolderPlus className="w-4 h-4 text-slate-800" />
              <h2 className="text-sm font-bold text-slate-900 font-display">
                Create / Bulk Assign Chapters
              </h2>
            </div>
            <span className="text-[11px] font-mono text-slate-500">
              {selectedTopics.length} / {APPROVED_TOPICS.length} Selected
            </span>
          </div>

          <p className="text-xs text-slate-600 leading-relaxed">
            Pick one or multiple chapters and a fixed question count. Extraction
            strictly stays on the selected chapter and files only generate once
            all assigned questions are collected.
          </p>

          <form
            onSubmit={handleBulkCreateChapters}
            className="flex flex-col gap-2.5"
          >
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => setSelectedTopics([...APPROVED_TOPICS])}
                className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
              >
                All (20)
              </button>
              <button
                type="button"
                onClick={() =>
                  setSelectedTopics(APPROVED_TOPICS.slice(0, 10))
                }
                className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
              >
                Class 11
              </button>
              <button
                type="button"
                onClick={() => setSelectedTopics(APPROVED_TOPICS.slice(10))}
                className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
              >
                Class 12
              </button>
              <button
                type="button"
                onClick={() => setSelectedTopics([])}
                className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 cursor-pointer"
              >
                Clear
              </button>
            </div>

            <div className="max-h-36 overflow-y-auto border border-slate-200 rounded-lg bg-slate-50 p-1.5 grid grid-cols-1 sm:grid-cols-2 gap-1">
              {APPROVED_TOPICS.map((t, idx) => {
                const checked = selectedTopics.includes(t);
                return (
                  <label
                    key={t}
                    className={`flex items-center gap-1.5 px-2 py-1 rounded text-[11px] cursor-pointer transition-colors ${
                      checked
                        ? "bg-slate-900 text-white font-medium"
                        : "text-slate-700 hover:bg-slate-200/70"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleTopic(t)}
                      className="accent-slate-900 cursor-pointer"
                    />
                    <span className="truncate">
                      {idx + 1}. {t}
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <select
                value={newDiff}
                onChange={(e) => setNewDiff(e.target.value as DifficultyMode)}
                className="px-2 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              >
                <option value="Easy">Easy</option>
                <option value="Medium">Medium</option>
                <option value="Hard">Hard</option>
                <option value="Mixed 20/60/20">Mixed</option>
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
                  : `Add ${selectedTopics.length} Chapter${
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
                {APPROVED_TOPICS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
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
                {APPROVED_TOPICS.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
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
