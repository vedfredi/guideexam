import React, { useMemo, useState } from "react";
import {
  BookOpen,
  ChevronRight,
  FolderPlus,
  Layers,
  ListPlus,
  Plus,
  Trash2,
} from "lucide-react";
import {
  DEFAULT_COURSES,
  DEFAULT_SUBJECTS,
  getCatalogChaptersFor,
  getCatalogCourses,
  getCatalogSubjectsForCourse,
  parseBulkChapterLines,
} from "../data/physicsPresets";
import { CatalogChapter, SafePortalUser } from "../types/portalAuth";
import {
  addCatalogChaptersInDb,
  deleteCatalogChapterInDb,
  recordActivityLogInDb,
} from "../services/firestorePortal";

interface CatalogManagerCardProps {
  currentUser: SafePortalUser;
  catalogChapters: CatalogChapter[];
  onCatalogChanged?: (course: string, subject: string) => void;
}

export const CatalogManagerCard: React.FC<CatalogManagerCardProps> = ({
  currentUser,
  catalogChapters,
  onCatalogChanged,
}) => {
  const existingCourses = useMemo(() => {
    const merged = getCatalogCourses(catalogChapters);
    const list = [...merged];
    for (const c of DEFAULT_COURSES) {
      if (!list.some((x) => x.toLowerCase() === c.toLowerCase())) {
        list.push(c);
      }
    }
    return list;
  }, [catalogChapters]);

  const [selectedCourse, setSelectedCourse] = useState<string>("JEE Main");
  const [customCourseMode, setCustomCourseMode] = useState(false);
  const [customCourseInput, setCustomCourseInput] = useState("");

  const activeCourse = customCourseMode
    ? customCourseInput.trim() || "JEE Main"
    : selectedCourse;

  const subjectsInCourse = useMemo(() => {
    const fromCatalog = getCatalogSubjectsForCourse(
      activeCourse,
      catalogChapters
    );
    const list = [...fromCatalog];
    for (const s of DEFAULT_SUBJECTS) {
      if (!list.some((x) => x.toLowerCase() === s.toLowerCase())) {
        list.push(s);
      }
    }
    return list;
  }, [activeCourse, catalogChapters]);

  const [selectedSubject, setSelectedSubject] = useState<string>("Chemistry");
  const [customSubjectMode, setCustomSubjectMode] = useState(false);
  const [customSubjectInput, setCustomSubjectInput] = useState("");

  const activeSubject = customSubjectMode
    ? customSubjectInput.trim() || "Physics"
    : selectedSubject;

  const chaptersInView = useMemo(
    () => getCatalogChaptersFor(activeCourse, activeSubject, catalogChapters),
    [activeCourse, activeSubject, catalogChapters]
  );

  // Add mode: manual single vs bulk paste
  const [addMode, setAddMode] = useState<"manual" | "bulk">("manual");

  // Manual inputs
  const [manualChapterName, setManualChapterName] = useState("");
  const [manualCode, setManualCode] = useState("");
  const [hardSetSizeInput, setHardSetSizeInput] = useState<string>("");

  // Bulk inputs
  const [bulkText, setBulkText] = useState("");
  const [bulkCodePrefix, setBulkCodePrefix] = useState("");

  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const parsedBulk = useMemo(
    () =>
      parseBulkChapterLines(bulkText, bulkCodePrefix, chaptersInView.length),
    [bulkText, bulkCodePrefix, chaptersInView.length]
  );

  const existingChapterNamesLower = useMemo(
    () => new Set(chaptersInView.map((c) => c.chapter.trim().toLowerCase())),
    [chaptersInView]
  );

  const bulkNewCount = useMemo(
    () =>
      parsedBulk.filter(
        (p) => !existingChapterNamesLower.has(p.chapter.toLowerCase())
      ).length,
    [parsedBulk, existingChapterNamesLower]
  );

  const parseHardSize = (): number | undefined => {
    const n = parseInt(hardSetSizeInput, 10);
    if (!Number.isFinite(n) || n < 1 || n > 200) return undefined;
    return n;
  };

  const handleAddManual = async (e: React.FormEvent) => {
    e.preventDefault();
    const courseVal = customCourseMode
      ? customCourseInput.trim()
      : selectedCourse.trim();
    const subjectVal = customSubjectMode
      ? customSubjectInput.trim()
      : selectedSubject.trim();
    const chapterVal = manualChapterName.trim();

    if (courseVal.length < 2) {
      setError("Enter a valid Course name (e.g. JEE Main, JEE Advanced, NEET).");
      return;
    }
    if (subjectVal.length < 2) {
      setError("Enter a valid Subject name (e.g. Physics, Mathematics, Chemistry).");
      return;
    }
    if (chapterVal.length < 2) {
      setError("Enter a chapter name (at least 2 characters).");
      return;
    }

    setError(null);
    setFeedback(null);
    setSaving(true);
    try {
      const { created, skipped } = await addCatalogChaptersInDb({
        course: courseVal,
        subject: subjectVal,
        chapters: [
          {
            chapter: chapterVal,
            code: manualCode.trim() || undefined,
          },
        ],
        defaultHardSetSize: parseHardSize(),
        createdByUid: currentUser.id,
        existingChapters: catalogChapters,
      });

      if (created.length === 0) {
        setError(
          `"${chapterVal}" already exists in ${courseVal} › ${subjectVal}.`
        );
      } else {
        setManualChapterName("");
        setManualCode("");
        if (customCourseMode) {
          setSelectedCourse(courseVal);
          setCustomCourseMode(false);
          setCustomCourseInput("");
        }
        if (customSubjectMode) {
          setSelectedSubject(subjectVal);
          setCustomSubjectMode(false);
          setCustomSubjectInput("");
        }
        void recordActivityLogInDb({
          user: currentUser,
          action: "catalog_updated",
          chapter: chapterVal,
          summary: `Added chapter "${chapterVal}" to ${courseVal} › ${subjectVal}`,
          details: manualCode.trim()
            ? `Code: ${manualCode.trim()}`
            : undefined,
        }).catch(() => {});
        setFeedback(
          `Added "${chapterVal}" to ${courseVal} › ${subjectVal}.${
            skipped.length > 0 ? ` (${skipped.length} duplicate skipped.)` : ""
          } It is now live in Bulk Assign & Contributor workspaces.`
        );
        onCatalogChanged?.(courseVal, subjectVal);
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Failed to add chapter."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleAddBulk = async (e: React.FormEvent) => {
    e.preventDefault();
    const courseVal = customCourseMode
      ? customCourseInput.trim()
      : selectedCourse.trim();
    const subjectVal = customSubjectMode
      ? customSubjectInput.trim()
      : selectedSubject.trim();

    if (courseVal.length < 2) {
      setError("Enter a valid Course name.");
      return;
    }
    if (subjectVal.length < 2) {
      setError("Enter a valid Subject name.");
      return;
    }
    if (parsedBulk.length === 0) {
      setError("Paste at least one chapter name (one per line or comma-separated).");
      return;
    }

    setError(null);
    setFeedback(null);
    setSaving(true);
    try {
      const { created, skipped } = await addCatalogChaptersInDb({
        course: courseVal,
        subject: subjectVal,
        chapters: parsedBulk,
        defaultHardSetSize: parseHardSize(),
        createdByUid: currentUser.id,
        existingChapters: catalogChapters,
      });

      if (created.length === 0) {
        setError(
          `All ${skipped.length} chapter(s) already exist in ${courseVal} › ${subjectVal}.`
        );
      } else {
        setBulkText("");
        if (customCourseMode) {
          setSelectedCourse(courseVal);
          setCustomCourseMode(false);
          setCustomCourseInput("");
        }
        if (customSubjectMode) {
          setSelectedSubject(subjectVal);
          setCustomSubjectMode(false);
          setCustomSubjectInput("");
        }
        void recordActivityLogInDb({
          user: currentUser,
          action: "catalog_updated",
          chapter: `${created.length} chapters`,
          summary: `Bulk added ${created.length} chapter(s) to ${courseVal} › ${subjectVal}`,
          details: created
            .slice(0, 4)
            .map((c) => c.chapter)
            .join(", "),
        }).catch(() => {});
        setFeedback(
          `Bulk added ${created.length} chapter(s) to ${courseVal} › ${subjectVal}${
            skipped.length > 0 ? ` (${skipped.length} duplicate skipped)` : ""
          }. They are immediately available for Bulk Assign & Contributors.`
        );
        onCatalogChanged?.(courseVal, subjectVal);
      }
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Failed to bulk add chapters."
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCustomChapter = async (item: CatalogChapter) => {
    setError(null);
    setFeedback(null);
    setDeletingId(item.id);
    try {
      await deleteCatalogChapterInDb(item.id);
      void recordActivityLogInDb({
        user: currentUser,
        action: "catalog_updated",
        chapter: item.chapter,
        summary: `Removed custom chapter "${item.chapter}" from ${item.course} › ${item.subject}`,
      }).catch(() => {});
      setFeedback(
        `Removed "${item.chapter}" from ${item.course} › ${item.subject}.`
      );
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Failed to delete chapter."
      );
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Layers className="w-4 h-4 text-indigo-700" />
          <h2 className="text-sm font-bold text-slate-900 font-display">
            Course › Subject › Chapter Catalog Manager (Manual &amp; Bulk Add)
          </h2>
        </div>
        <div className="flex items-center gap-1.5 text-[11px] font-mono text-slate-600">
          <span className="font-semibold text-slate-900">{activeCourse}</span>
          <ChevronRight className="w-3 h-3 text-slate-400" />
          <span className="font-semibold text-indigo-700">{activeSubject}</span>
          <ChevronRight className="w-3 h-3 text-slate-400" />
          <span>{chaptersInView.length} Chapters</span>
        </div>
      </div>

      <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left 7 cols: Course > Subject > Manual / Bulk Add Form */}
        <div className="lg:col-span-7 flex flex-col gap-3.5">
          {/* Step 1 & Step 2: Course & Subject Selection */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {/* Step 1: Course */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-semibold text-slate-700">
                  1. Course (e.g. JEE Main, JEE Advanced, NEET)
                </label>
                <button
                  type="button"
                  onClick={() => setCustomCourseMode((v) => !v)}
                  className="text-[11px] font-semibold text-indigo-700 hover:underline cursor-pointer"
                >
                  {customCourseMode ? "Pick Existing" : "+ New Course"}
                </button>
              </div>
              {customCourseMode ? (
                <input
                  type="text"
                  value={customCourseInput}
                  onChange={(e) => setCustomCourseInput(e.target.value)}
                  maxLength={60}
                  placeholder="Type new course (e.g. JEE Advanced)"
                  className="px-2.5 py-1.5 text-xs bg-white border border-indigo-300 rounded-lg text-slate-900 focus:outline-none focus:border-indigo-700"
                />
              ) : (
                <select
                  value={selectedCourse}
                  onChange={(e) => setSelectedCourse(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                >
                  {existingCourses.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Step 2: Subject */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-semibold text-slate-700">
                  2. Subject (inside {activeCourse})
                </label>
                <button
                  type="button"
                  onClick={() => setCustomSubjectMode((v) => !v)}
                  className="text-[11px] font-semibold text-indigo-700 hover:underline cursor-pointer"
                >
                  {customSubjectMode ? "Pick Existing" : "+ New Subject"}
                </button>
              </div>
              {customSubjectMode ? (
                <input
                  type="text"
                  value={customSubjectInput}
                  onChange={(e) => setCustomSubjectInput(e.target.value)}
                  maxLength={60}
                  placeholder="Type subject (e.g. Organic Chemistry)"
                  className="px-2.5 py-1.5 text-xs bg-white border border-indigo-300 rounded-lg text-slate-900 focus:outline-none focus:border-indigo-700"
                />
              ) : (
                <select
                  value={selectedSubject}
                  onChange={(e) => setSelectedSubject(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                >
                  {subjectsInCourse.map((s) => {
                    const count = getCatalogChaptersFor(
                      activeCourse,
                      s,
                      catalogChapters
                    ).length;
                    return (
                      <option key={s} value={s}>
                        {s} ({count} {count === 1 ? "chapter" : "chapters"})
                      </option>
                    );
                  })}
                </select>
              )}
            </div>
          </div>

          {/* Step 3: Mode Switcher (Manual vs Bulk) */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
            <span className="text-[11px] font-semibold text-slate-700">
              3. Add Chapter(s) to {activeCourse} › {activeSubject}
            </span>
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setAddMode("manual")}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-colors ${
                  addMode === "manual"
                    ? "bg-slate-900 text-white"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Plus className="w-3 h-3" />
                <span>Manual (Single)</span>
              </button>
              <button
                type="button"
                onClick={() => setAddMode("bulk")}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold cursor-pointer transition-colors ${
                  addMode === "bulk"
                    ? "bg-indigo-700 text-white"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <ListPlus className="w-3 h-3" />
                <span>Bulk Add (Paste List)</span>
              </button>
            </div>
          </div>

          {addMode === "manual" ? (
            <form onSubmit={handleAddManual} className="flex flex-col gap-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <input
                  type="text"
                  value={manualChapterName}
                  onChange={(e) => setManualChapterName(e.target.value)}
                  maxLength={100}
                  required
                  placeholder="Chapter name (e.g. Chemical Bonding and Molecular Structure)"
                  className="sm:col-span-6 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-slate-900"
                />
                <input
                  type="text"
                  value={manualCode}
                  onChange={(e) => setManualCode(e.target.value)}
                  maxLength={24}
                  placeholder="Code (optional, e.g. CH-MCQ-01)"
                  className="sm:col-span-3 px-2.5 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-slate-900"
                />
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={hardSetSizeInput}
                  onChange={(e) => setHardSetSizeInput(e.target.value)}
                  placeholder="Hard Qs (opt)"
                  title="Optional default question count when Hard difficulty is selected (e.g. 10)"
                  className="sm:col-span-3 px-2.5 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-slate-900"
                />
              </div>
              <button
                type="submit"
                disabled={saving || manualChapterName.trim().length < 2}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-lg cursor-pointer w-fit"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                <span>
                  {saving
                    ? "Saving Chapter..."
                    : `Add Chapter to ${activeCourse} › ${activeSubject}`}
                </span>
              </button>
            </form>
          ) : (
            <form onSubmit={handleAddBulk} className="flex flex-col gap-2.5">
              <textarea
                rows={5}
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                placeholder={`Paste one chapter per line (or comma-separated). Numbering & optional codes are parsed automatically:\n1. Some Basic Concepts in Chemistry\n2. Atomic Structure\n[CH-MCQ-03] Chemical Bonding and Molecular Structure\nCH-MCQ-04: Chemical Thermodynamics`}
                className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-indigo-700"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={bulkCodePrefix}
                  onChange={(e) => setBulkCodePrefix(e.target.value)}
                  maxLength={18}
                  placeholder="Auto-Code Prefix (optional, e.g. CH-MCQ)"
                  className="px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                />
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={hardSetSizeInput}
                  onChange={(e) => setHardSetSizeInput(e.target.value)}
                  placeholder="Default Hard Set Size (optional, e.g. 10)"
                  className="px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                />
              </div>

              {parsedBulk.length > 0 && (
                <div className="bg-indigo-50/70 border border-indigo-200 rounded-lg px-3 py-2 text-[11px] text-indigo-950 flex flex-col gap-1">
                  <div className="font-semibold">
                    Parsed {parsedBulk.length} chapter
                    {parsedBulk.length === 1 ? "" : "s"} ·{" "}
                    <span className="text-emerald-700">
                      {bulkNewCount} new
                    </span>
                    {parsedBulk.length - bulkNewCount > 0 && (
                      <span className="text-slate-500">
                        {" "}
                        · {parsedBulk.length - bulkNewCount} duplicate skipped
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] font-mono text-indigo-800 truncate">
                    Preview:{" "}
                    {parsedBulk
                      .slice(0, 4)
                      .map((p) =>
                        p.code ? `[${p.code}] ${p.chapter}` : p.chapter
                      )
                      .join(" · ")}
                    {parsedBulk.length > 4
                      ? ` · +${parsedBulk.length - 4} more`
                      : ""}
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={saving || bulkNewCount === 0}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-indigo-700 hover:bg-indigo-800 disabled:opacity-40 rounded-lg cursor-pointer w-fit"
              >
                <ListPlus className="w-3.5 h-3.5" />
                <span>
                  {saving
                    ? "Adding Chapters..."
                    : `Bulk Add ${bulkNewCount} Chapter${
                        bulkNewCount === 1 ? "" : "s"
                      } to ${activeCourse} › ${activeSubject}`}
                </span>
              </button>
            </form>
          )}

          {feedback && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
              {feedback}
            </div>
          )}
          {error && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {error}
            </div>
          )}
        </div>

        {/* Right 5 cols: Live Chapter List for selected Course > Subject */}
        <div className="lg:col-span-5 border border-slate-200 rounded-lg bg-slate-50/70 flex flex-col overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-slate-200 bg-white flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
              <BookOpen className="w-3.5 h-3.5 text-slate-700" />
              <span>
                {activeCourse} › {activeSubject} ({chaptersInView.length})
              </span>
            </div>
            <span className="text-[10px] font-mono text-slate-500">
              Firestore Synced
            </span>
          </div>

          {chaptersInView.length === 0 ? (
            <div className="p-4 text-xs text-slate-500 text-center">
              No chapters in <strong>{activeCourse} › {activeSubject}</strong>{" "}
              yet. Add one manually or paste a bulk chapter list on the left.
            </div>
          ) : (
            <div className="max-h-64 overflow-y-auto divide-y divide-slate-200">
              {chaptersInView.map((item, idx) => (
                <div
                  key={item.id}
                  className="px-3 py-2 flex items-center justify-between gap-2 text-xs bg-white hover:bg-slate-50"
                >
                  <div className="min-w-0 flex items-center gap-1.5">
                    <span className="text-[10px] font-mono text-slate-400 w-5 shrink-0">
                      {idx + 1}.
                    </span>
                    {item.code && (
                      <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-mono text-[10px] font-semibold shrink-0">
                        {item.code}
                      </span>
                    )}
                    <span className="truncate font-medium text-slate-800">
                      {item.chapter}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {item.builtIn ? (
                      <span className="text-[10px] font-mono text-slate-400">
                        Built-in
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={deletingId === item.id}
                        onClick={() => void handleDeleteCustomChapter(item)}
                        title={`Delete custom chapter "${item.chapter}"`}
                        className="p-1 text-slate-400 hover:text-red-600 disabled:opacity-40 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
