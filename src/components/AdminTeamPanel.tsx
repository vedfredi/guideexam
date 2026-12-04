import React, { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import {
  APPROVED_TOPICS,
  ApprovedTopic,
  DifficultyMode,
  LanguageMode,
} from "../data/physicsPresets";
import {
  ActivityLogAction,
  ActivityLogEntry,
  ChapterIssueRequest,
  SafePortalUser,
  TopicAssignment,
} from "../types/portalAuth";

interface AdminTeamPanelProps {
  users: SafePortalUser[];
  assignments: TopicAssignment[];
  issueRequests: ChapterIssueRequest[];
  activityLogs: ActivityLogEntry[];
  defaultTargetSetSize: number;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onRefreshAdminData: () => Promise<void>;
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
};

export const AdminTeamPanel: React.FC<AdminTeamPanelProps> = ({
  users,
  assignments,
  issueRequests,
  activityLogs,
  defaultTargetSetSize,
  authFetch,
  onRefreshAdminData,
}) => {
  const contributors = users.filter((u) => u.role === "contributor");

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
      const res = await authFetch("/api/admin/activity-logs", {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not clear activity logs.");
      setNotice("Cleared previous activity log history.");
      await onRefreshAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to clear logs.");
    } finally {
      setClearingLogs(false);
    }
  };

  // Create contributor state
  const [newUsername, setNewUsername] = useState("");
  const [newDisplayName, setNewDisplayName] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [creatingUser, setCreatingUser] = useState(false);

  // Bulk assign chapters state
  const [assignUserId, setAssignUserId] = useState<string>(
    contributors[0]?.id || ""
  );
  const [selectedTopics, setSelectedTopics] = useState<ApprovedTopic[]>([
    "Kinematics",
  ]);
  const [assignDiff, setAssignDiff] = useState<DifficultyMode>("Easy");
  const [assignLang, setAssignLang] = useState<LanguageMode>("en");
  const [assignSize, setAssignSize] = useState<string>(
    String(defaultTargetSetSize)
  );
  const [assigning, setAssigning] = useState(false);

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

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotice(null);
    setError(null);
    setCreatingUser(true);
    try {
      const res = await authFetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: newUsername.trim(),
          displayName: newDisplayName.trim() || newUsername.trim(),
          password: newPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create contributor.");
      setNewUsername("");
      setNewDisplayName("");
      setNewPassword("");
      setAssignUserId(data.user.id);
      setNotice(
        `Created contributor "${data.user.displayName}" (@${data.user.username}). Share their username and password so they can sign in on the portal.`
      );
      await onRefreshAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to create user.");
    } finally {
      setCreatingUser(false);
    }
  };

  const handleDeleteUser = async (u: SafePortalUser) => {
    setNotice(null);
    setError(null);
    try {
      const res = await authFetch(`/api/admin/users/${u.id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not remove user.");
      setNotice(`Removed contributor @${u.username}.`);
      await onRefreshAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to remove user.");
    }
  };

  const handleBulkAssignTopics = async (e: React.FormEvent) => {
    e.preventDefault();
    if (contributors.length === 0) {
      setError("Create a contributor account first before assigning chapters.");
      return;
    }
    if (selectedTopics.length === 0) {
      setError("Select at least one Physics chapter to assign.");
      return;
    }
    const targetUserIds =
      assignUserId === "__ALL__"
        ? contributors.map((c) => c.id)
        : [assignUserId || contributors[0].id];

    setNotice(null);
    setError(null);
    setAssigning(true);
    try {
      const targetQty = Math.max(
        1,
        Math.min(200, parseInt(assignSize, 10) || defaultTargetSetSize)
      );
      const res = await authFetch("/api/admin/assignments/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userIds: targetUserIds,
          topics: selectedTopics,
          difficultyMode: assignDiff,
          languageMode: assignLang,
          targetSetSize: targetQty,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to assign chapters.");
      const skippedMsg =
        Array.isArray(data.skipped) && data.skipped.length > 0
          ? ` (${data.skipped.length} already active skipped.)`
          : "";
      setNotice(
        `Bulk assigned ${data.createdCount} chapter(s) (${assignDiff} · Fixed ${targetQty} Qs each).${skippedMsg}`
      );
      await onRefreshAdminData();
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
      const res = await authFetch(`/api/admin/assignments/${id}/reopen`, {
        method: "POST",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to reopen chapter.");
      setNotice(
        `Reopened "${data.assignment.topic}" for ${data.assignment.displayName}.`
      );
      await onRefreshAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Reopen failed.");
    }
  };

  const handleDeleteAssignment = async (id: string) => {
    setNotice(null);
    setError(null);
    try {
      const res = await authFetch(`/api/admin/assignments/${id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to remove assignment.");
      setNotice("Removed chapter assignment.");
      await onRefreshAdminData();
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
      const res = await authFetch(
        `/api/admin/issue-requests/${reqItem.id}/resolve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            newTopic: action === "reassign" ? newTopic : undefined,
            adminNote: resolveNotes[reqItem.id] || "",
          }),
        }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not update request.");
      setNotice(
        action === "reopen"
          ? `Reopened "${reqItem.topic}" for ${reqItem.displayName}.`
          : action === "reassign"
          ? `Reassigned ${reqItem.displayName} to "${newTopic}".`
          : `Marked request from ${reqItem.displayName} as resolved.`
      );
      await onRefreshAdminData();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to resolve request.");
    }
  };

  const pendingRequests = issueRequests.filter((r) => r.status === "pending");
  const activeAssignments = assignments.filter((a) => a.status === "assigned");
  const completedAssignments = assignments.filter(
    (a) => a.status === "completed"
  );

  return (
    <div className="flex flex-col gap-6">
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

      {/* Top Grid: Create Contributors + Assign Chapter (Portal-Only Gemini/OpenAI) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* 1. Create Contributor Account */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 font-display flex items-center gap-2">
              <UserPlus className="w-4 h-4 text-slate-700" />
              <span>Add Team Contributor</span>
            </h2>
            <span className="text-[11px] font-mono text-slate-500">
              Portal Only · Full Activity Logged
            </span>
          </div>
          <p className="text-xs text-slate-500">
            Contributors sign in to this portal, upload/paste images &amp; PDFs
            with Gemini or OpenAI, manage chapters &amp; questions, and download
            all generated <code className="font-mono">.xlsx</code> +{" "}
            <code className="font-mono">.zip</code> files. Every add, download,
            and delete is recorded in the Live Activity Log below.
          </p>
          <form onSubmit={handleCreateUser} className="flex flex-col gap-2.5">
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                placeholder="Username (e.g. rahul)"
                required
                className="px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              />
              <input
                type="text"
                value={newDisplayName}
                onChange={(e) => setNewDisplayName(e.target.value)}
                placeholder="Full Name"
                className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              />
            </div>
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Initial Password (min 6 chars)"
              required
              minLength={6}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
            />
            <button
              type="submit"
              disabled={creatingUser}
              className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              <span>
                {creatingUser ? "Creating..." : "Create Contributor"}
              </span>
            </button>
          </form>
        </section>

        {/* 2. Bulk Assign Chapters / Topics to Contributor(s) */}
        <section className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 font-display flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-slate-700" />
              <span>Bulk Assign Chapters</span>
            </h2>
            <span className="text-[11px] font-mono text-slate-500">
              {selectedTopics.length} / {APPROVED_TOPICS.length} Selected
            </span>
          </div>
          <p className="text-xs text-slate-500">
            Select one or multiple chapters (or all 20) and assign them in one
            click. Each chapter strictly locks its fixed question count and
            auto-removes when done.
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
                <option value="">Create a contributor first...</option>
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
                onClick={() => setSelectedTopics([...APPROVED_TOPICS])}
                className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
              >
                Select All (20)
              </button>
              <button
                type="button"
                onClick={() =>
                  setSelectedTopics(APPROVED_TOPICS.slice(0, 10))
                }
                className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
              >
                Class 11 (1–10)
              </button>
              <button
                type="button"
                onClick={() => setSelectedTopics(APPROVED_TOPICS.slice(10))}
                className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium cursor-pointer"
              >
                Class 12 (11–20)
              </button>
              <button
                type="button"
                onClick={() => setSelectedTopics([])}
                className="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 cursor-pointer"
              >
                Clear
              </button>
            </div>

            <div className="max-h-44 overflow-y-auto border border-slate-200 rounded-lg bg-slate-50 p-2 grid grid-cols-1 sm:grid-cols-2 gap-1">
              {APPROVED_TOPICS.map((t, idx) => {
                const checked = selectedTopics.includes(t);
                return (
                  <label
                    key={t}
                    className={`flex items-center gap-2 px-2 py-1 rounded text-[11px] cursor-pointer transition-colors ${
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
                value={assignDiff}
                onChange={(e) =>
                  setAssignDiff(e.target.value as DifficultyMode)
                }
                className="px-2 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
              >
                <option value="Easy">Easy</option>
                <option value="Medium">Medium</option>
                <option value="Hard">Hard</option>
                <option value="Mixed 20/60/20">Mixed</option>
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
                  : `Bulk Assign ${selectedTopics.length} Chapter${
                      selectedTopics.length === 1 ? "" : "s"
                    } (Fixed ${assignSize || defaultTargetSetSize} Qs Each)`}
              </span>
            </button>
          </form>
        </section>
      </div>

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
          <button
            type="button"
            onClick={() => void onRefreshAdminData()}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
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
                      {APPROVED_TOPICS.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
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
            No contributors created yet. Use &ldquo;Add Team Contributor&rdquo;
            above to create accounts for your team members.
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
                        <span className="text-emerald-700">
                          {userDone.length} done
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => handleDeleteUser(u)}
                          className="p-1.5 text-slate-400 hover:text-red-600 cursor-pointer"
                          title="Delete contributor account"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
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
              {activeAssignments.map((a) => (
                <div
                  key={a.id}
                  className="px-4 py-3 flex items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-semibold text-slate-900">
                      {a.topic}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {a.displayName} (@{a.username}) · {a.difficultyMode} ·
                      Fixed {a.targetSetSize} Qs · {a.languageMode}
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
              ))}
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
              {completedAssignments.map((a) => (
                <div
                  key={a.id}
                  className="px-4 py-3 flex items-center justify-between gap-2 text-xs"
                >
                  <div>
                    <div className="font-semibold text-slate-900">
                      {a.topic}{" "}
                      {a.completedQuestionRange && (
                        <span className="font-mono text-emerald-700 font-normal">
                          ({a.completedQuestionRange})
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {a.displayName} (@{a.username}) · Completed{" "}
                      {a.completedAt
                        ? new Date(a.completedAt).toLocaleString()
                        : ""}
                    </div>
                  </div>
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
              ))}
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

            <button
              type="button"
              onClick={() => void onRefreshAdminData()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Refresh</span>
            </button>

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
