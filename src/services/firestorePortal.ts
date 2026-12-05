import type { User } from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from "firebase/firestore";
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
} from "../firebase";
import {
  BUILT_IN_CATALOG_CHAPTERS,
  getCourseForTopic,
  getSubjectForTopic,
  type ApprovedTopic,
  type DifficultyMode,
  type LanguageMode,
  type QuestionRow,
} from "../data/physicsPresets";
import type {
  ActivityLogAction,
  ActivityLogEntry,
  CatalogChapter,
  ChapterIssueRequest,
  GeneratedArchiveSummary,
  IssueType,
  PayoutCurrency,
  PayoutStatus,
  SafePortalUser,
  TopicAssignment,
  WorkReviewStatus,
  WorkspaceDraftSummary,
} from "../types/portalAuth";
import {
  buildBundleBaseName,
  buildWorkbookFilename,
  buildZipFilename,
  getNextSequentialId,
  getStartAndEndIds,
} from "../utils/exportUtils";

export interface PortalGlobalRules {
  targetSetSize: number;
  lockSetSize: boolean;
  nextGlobalStartId: string;
}

const DEFAULT_RULES: PortalGlobalRules = {
  targetSetSize: 20,
  lockSetSize: true,
  nextGlobalStartId: "Q001",
};

function tsToIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === "object" && val !== null && "toDate" in val) {
    try {
      return (val as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  if (typeof val === "string") return val;
  return new Date().toISOString();
}

function makeDocId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_\-]/g, "");
}

function sanitizeUsername(raw: string, fallbackUid: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, "")
    .slice(0, 44);
  if (cleaned.length >= 2) return cleaned;
  return `user_${fallbackUid.slice(0, 8).toLowerCase()}`;
}

function sanitizeQuestionId(qid: string, fallback = "Q001"): string {
  const cleaned = String(qid || "")
    .trim()
    .toUpperCase();
  return /^[A-Z]{1,4}[0-9]{1,6}$/.test(cleaned) ? cleaned : fallback;
}

function sortByIsoDesc<T>(items: T[], getIso: (item: T) => string): T[] {
  return [...items].sort((a, b) =>
    getIso(b).localeCompare(getIso(a))
  );
}

// =========================================================================
// USER PROFILE SYNC & BOOTSTRAPPED ADMIN RESOLUTION
// =========================================================================

export async function syncSignedInUserProfile(
  fbUser: User
): Promise<SafePortalUser> {
  const uid = fbUser.uid;
  const email = (fbUser.email || "").trim().toLowerCase();
  const isBootstrapped =
    email === BOOTSTRAPPED_ADMIN_EMAIL && fbUser.emailVerified;

  let isAdminRole = isBootstrapped;
  if (!isAdminRole) {
    try {
      const adminSnap = await getDoc(doc(db, "admins", uid));
      if (adminSnap.exists()) {
        isAdminRole = true;
      }
    } catch {
      // Non-admin users without admin doc simply resolve to contributor
    }
  }

  const userDocRef = doc(db, "users", uid);
  const privateDocRef = doc(db, "users", uid, "private", "info");
  const role: "admin" | "contributor" = isAdminRole ? "admin" : "contributor";

  const derivedUsername = sanitizeUsername(
    email.split("@")[0] || fbUser.displayName || "member",
    uid
  );
  const derivedDisplayName = (
    fbUser.displayName ||
    derivedUsername ||
    "Portal Member"
  )
    .trim()
    .slice(0, 80);

  let createdAtIso = new Date().toISOString();
  let finalUsername = derivedUsername;
  let finalDisplayName = derivedDisplayName;
  let finalRole: "admin" | "contributor" = role;
  let finalActive = true;
  let finalRatePerQuestion: number | undefined;
  let finalRatePerChapter: number | undefined;
  let finalCurrency: PayoutCurrency | undefined;

  try {
    const existingSnap = await getDoc(userDocRef);
    if (!existingSnap.exists()) {
      await setDoc(userDocRef, {
        uid,
        username: derivedUsername,
        displayName: derivedDisplayName,
        role,
        active: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const d = existingSnap.data();
      createdAtIso = tsToIso(d.createdAt);
      finalUsername = String(d.username || derivedUsername);
      finalDisplayName = String(d.displayName || derivedDisplayName);
      finalActive = d.active !== false;
      finalRole = isAdminRole ? "admin" : d.role === "admin" ? "admin" : "contributor";
      if (typeof d.ratePerQuestion === "number" && d.ratePerQuestion >= 0) {
        finalRatePerQuestion = d.ratePerQuestion;
      }
      if (typeof d.ratePerChapter === "number" && d.ratePerChapter >= 0) {
        finalRatePerChapter = d.ratePerChapter;
      }
      if (d.currency === "INR" || d.currency === "USD") {
        finalCurrency = d.currency;
      }

      if (isAdminRole && d.role !== "admin") {
        await updateDoc(userDocRef, {
          role: "admin",
          updatedAt: serverTimestamp(),
        });
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}`);
  }

  // Sync isolated PII email document (owner/admin only)
  if (email.length >= 3) {
    try {
      const privSnap = await getDoc(privateDocRef);
      if (!privSnap.exists()) {
        await setDoc(privateDocRef, {
          uid,
          email: email.slice(0, 160),
          updatedAt: serverTimestamp(),
        });
      } else if (privSnap.data().email !== email.slice(0, 160)) {
        await updateDoc(privateDocRef, {
          email: email.slice(0, 160),
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.WRITE,
        `users/${uid}/private/info`
      );
    }
  }

  // Ensure /portalSettings/global exists when Admin signs in
  if (isAdminRole) {
    try {
      const settingsRef = doc(db, "portalSettings", "global");
      const settingsSnap = await getDoc(settingsRef);
      if (!settingsSnap.exists()) {
        await setDoc(settingsRef, {
          targetSetSize: DEFAULT_RULES.targetSetSize,
          lockSetSize: DEFAULT_RULES.lockSetSize,
          nextGlobalStartId: DEFAULT_RULES.nextGlobalStartId,
          updatedBy: uid,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, "portalSettings/global");
    }
  }

  return {
    id: uid,
    username: finalUsername,
    displayName: finalDisplayName,
    role: finalRole,
    telegramLinkCode: "",
    active: finalActive,
    ratePerQuestion: finalRatePerQuestion,
    ratePerChapter: finalRatePerChapter,
    currency: finalCurrency,
    createdAt: createdAtIso,
  };
}

export function subscribeOwnUserProfile(
  uid: string,
  onData: (patch: {
    ratePerQuestion?: number;
    ratePerChapter?: number;
    currency?: PayoutCurrency;
  }) => void
): Unsubscribe {
  return onSnapshot(
    doc(db, "users", uid),
    (snap) => {
      if (!snap.exists()) return;
      const d = snap.data();
      onData({
        ratePerQuestion:
          typeof d.ratePerQuestion === "number" && d.ratePerQuestion >= 0
            ? d.ratePerQuestion
            : undefined,
        ratePerChapter:
          typeof d.ratePerChapter === "number" && d.ratePerChapter >= 0
            ? d.ratePerChapter
            : undefined,
        currency:
          d.currency === "USD" || d.currency === "INR"
            ? (d.currency as PayoutCurrency)
            : undefined,
      });
    },
    () => {
      // ignore transient listener errors
    }
  );
}

// =========================================================================
// PORTAL GLOBAL SETTINGS
// =========================================================================

export function subscribePortalSettings(
  onData: (rules: PortalGlobalRules) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = "portalSettings/global";
  return onSnapshot(
    doc(db, "portalSettings", "global"),
    (snap) => {
      if (!snap.exists()) {
        onData({ ...DEFAULT_RULES });
        return;
      }
      const d = snap.data();
      onData({
        targetSetSize:
          typeof d.targetSetSize === "number"
            ? Math.max(1, Math.min(200, Math.round(d.targetSetSize)))
            : DEFAULT_RULES.targetSetSize,
        lockSetSize:
          typeof d.lockSetSize === "boolean"
            ? d.lockSetSize
            : DEFAULT_RULES.lockSetSize,
        nextGlobalStartId: sanitizeQuestionId(
          String(d.nextGlobalStartId || DEFAULT_RULES.nextGlobalStartId)
        ),
      });
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch {
        // already logged
      }
    }
  );
}

export async function updatePortalSettingsInDb(
  updates: Partial<PortalGlobalRules>,
  actorUid: string
): Promise<void> {
  const path = "portalSettings/global";
  const ref = doc(db, "portalSettings", "global");
  try {
    const snap = await getDoc(ref);
    const current: PortalGlobalRules = snap.exists()
      ? {
          targetSetSize: Number(snap.data().targetSetSize) || 20,
          lockSetSize:
            typeof snap.data().lockSetSize === "boolean"
              ? snap.data().lockSetSize
              : true,
          nextGlobalStartId: sanitizeQuestionId(
            String(snap.data().nextGlobalStartId || "Q001")
          ),
        }
      : { ...DEFAULT_RULES };

    const nextPayload = {
      targetSetSize: Math.max(
        1,
        Math.min(
          200,
          Math.round(updates.targetSetSize ?? current.targetSetSize)
        )
      ),
      lockSetSize:
        typeof updates.lockSetSize === "boolean"
          ? updates.lockSetSize
          : current.lockSetSize,
      nextGlobalStartId: sanitizeQuestionId(
        updates.nextGlobalStartId ?? current.nextGlobalStartId
      ),
      updatedBy: actorUid.slice(0, 128),
      updatedAt: serverTimestamp(),
    };

    if (snap.exists()) {
      await updateDoc(ref, nextPayload);
    } else {
      await setDoc(ref, nextPayload);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

// =========================================================================
// TEAM USERS (ADMIN DIRECTORY)
// =========================================================================

export function subscribeTeamUsers(
  onData: (users: SafePortalUser[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = "users";
  const q = query(collection(db, path), limit(150));
  return onSnapshot(
    q,
    (snap) => {
      const list: SafePortalUser[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.uid || d.id),
          username: String(data.username || "member"),
          displayName: String(data.displayName || data.username || "Member"),
          role: data.role === "admin" ? "admin" : "contributor",
          telegramLinkCode: "",
          active: data.active !== false,
          ratePerQuestion:
            typeof data.ratePerQuestion === "number" && data.ratePerQuestion >= 0
              ? data.ratePerQuestion
              : undefined,
          ratePerChapter:
            typeof data.ratePerChapter === "number" && data.ratePerChapter >= 0
              ? data.ratePerChapter
              : undefined,
          currency:
            data.currency === "USD" || data.currency === "INR"
              ? (data.currency as PayoutCurrency)
              : undefined,
          createdAt: tsToIso(data.createdAt),
        };
      });
      onData(sortByIsoDesc(list, (u) => u.createdAt));
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // logged
      }
    }
  );
}

export async function updateUserPayoutRatesInDb(args: {
  targetUserId: string;
  ratePerQuestion: number;
  ratePerChapter: number;
  currency: PayoutCurrency;
}): Promise<void> {
  const path = `users/${args.targetUserId}`;
  const cleanPerQ = Math.max(
    0,
    Math.min(100000, Math.round(Number(args.ratePerQuestion || 0) * 100) / 100)
  );
  const cleanPerChap = Math.max(
    0,
    Math.min(1000000, Math.round(Number(args.ratePerChapter || 0) * 100) / 100)
  );
  const cleanCurrency: PayoutCurrency =
    args.currency === "USD" ? "USD" : "INR";
  try {
    await updateDoc(doc(db, "users", args.targetUserId), {
      ratePerQuestion: cleanPerQ,
      ratePerChapter: cleanPerChap,
      currency: cleanCurrency,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function promoteUserToAdminInDb(
  targetUserId: string,
  grantedByUid: string
): Promise<void> {
  const batch = writeBatch(db);
  batch.set(doc(db, "admins", targetUserId), {
    uid: targetUserId,
    role: "admin",
    grantedBy: grantedByUid.slice(0, 128),
    grantedAt: serverTimestamp(),
  });
  batch.update(doc(db, "users", targetUserId), {
    role: "admin",
    updatedAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `admins/${targetUserId}`);
  }
}

export async function deleteTeamUserInDb(targetUserId: string): Promise<void> {
  try {
    const activeAssignmentsSnap = await getDocs(
      query(
        collection(db, "assignments"),
        where("userId", "==", targetUserId),
        limit(200)
      )
    );
    const batch = writeBatch(db);
    for (const docSnap of activeAssignmentsSnap.docs) {
      if (docSnap.data().status === "assigned") {
        batch.delete(docSnap.ref);
      }
    }
    batch.delete(doc(db, "users", targetUserId, "private", "info"));
    batch.delete(doc(db, "users", targetUserId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${targetUserId}`);
  }
}

// =========================================================================
// CHAPTER ASSIGNMENTS (ALL USERS AGGREGATED FOR ADMIN)
// =========================================================================

export function subscribeAssignments(
  uid: string,
  isAdmin: boolean,
  onData: (assignments: TopicAssignment[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = "assignments";
  const q = isAdmin
    ? query(collection(db, path), limit(300))
    : query(collection(db, path), where("userId", "==", uid), limit(150));

  return onSnapshot(
    q,
    (snap) => {
      const list: TopicAssignment[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          userId: String(data.userId || ""),
          username: String(data.username || ""),
          displayName: String(data.displayName || ""),
          course: data.course ? String(data.course) : undefined,
          subject: data.subject ? String(data.subject) : undefined,
          topic: data.topic as ApprovedTopic,
          difficultyMode: (data.difficultyMode || "Easy") as DifficultyMode,
          languageMode: (data.languageMode || "en") as LanguageMode,
          targetSetSize: Number(data.targetSetSize) || 20,
          status: data.status === "completed" ? "completed" : "assigned",
          assignedAt: tsToIso(data.assignedAt),
          assignedBy: String(data.assignedBy || ""),
          completedAt: data.completedAt ? tsToIso(data.completedAt) : undefined,
          completedArchiveId: data.completedArchiveId
            ? String(data.completedArchiveId)
            : undefined,
          completedBaseName: data.completedBaseName
            ? String(data.completedBaseName)
            : undefined,
          completedQuestionRange: data.completedQuestionRange
            ? String(data.completedQuestionRange)
            : undefined,
          submittedQuestionCount:
            typeof data.submittedQuestionCount === "number"
              ? data.submittedQuestionCount
              : undefined,
          reviewStatus:
            data.reviewStatus === "pending_review" ||
            data.reviewStatus === "approved" ||
            data.reviewStatus === "rejected"
              ? (data.reviewStatus as WorkReviewStatus)
              : undefined,
          reviewComment: data.reviewComment
            ? String(data.reviewComment)
            : undefined,
          reviewedBy: data.reviewedBy ? String(data.reviewedBy) : undefined,
          reviewedAt: data.reviewedAt ? tsToIso(data.reviewedAt) : undefined,
          rejectionCount:
            typeof data.rejectionCount === "number"
              ? data.rejectionCount
              : undefined,
          payoutStatus:
            data.payoutStatus === "paid" || data.payoutStatus === "unpaid"
              ? (data.payoutStatus as PayoutStatus)
              : undefined,
          paidAt: data.paidAt ? tsToIso(data.paidAt) : undefined,
        };
      });
      onData(sortByIsoDesc(list, (a) => a.assignedAt));
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // logged
      }
    }
  );
}

export async function createBulkAssignmentsInDb(args: {
  targets: Array<Pick<SafePortalUser, "id" | "username" | "displayName">>;
  course?: string;
  subject?: string;
  topics: ApprovedTopic[];
  difficultyMode: DifficultyMode;
  languageMode: LanguageMode;
  targetSetSize: number;
  assignedBy: string;
  existingAssignments: TopicAssignment[];
}): Promise<{ created: TopicAssignment[]; skipped: string[] }> {
  const targetQty = Math.max(
    1,
    Math.min(200, Math.round(args.targetSetSize || 20))
  );
  const created: TopicAssignment[] = [];
  const skipped: string[] = [];

  const toCommit: Array<{ id: string; payload: Record<string, unknown> }> = [];

  for (const target of args.targets) {
    for (const topic of args.topics) {
      const resolvedCourse = (args.course?.trim() || getCourseForTopic(topic)).slice(
        0,
        60
      );
      const resolvedSubject = (
        args.subject?.trim() || getSubjectForTopic(topic)
      ).slice(0, 60);

      const duplicate = args.existingAssignments.some(
        (a) =>
          a.userId === target.id &&
          a.topic === topic &&
          a.difficultyMode === args.difficultyMode &&
          a.status === "assigned"
      );
      if (duplicate) {
        skipped.push(`${topic} (${target.displayName})`);
        continue;
      }

      const id = makeDocId("asgn");
      const nowIso = new Date().toISOString();
      const record: TopicAssignment = {
        id,
        userId: target.id,
        username: target.username.slice(0, 48),
        displayName: target.displayName.slice(0, 80),
        course: resolvedCourse,
        subject: resolvedSubject,
        topic: topic.trim().slice(0, 100),
        difficultyMode: args.difficultyMode,
        languageMode: args.languageMode,
        targetSetSize: targetQty,
        status: "assigned",
        assignedAt: nowIso,
        assignedBy: args.assignedBy.slice(0, 80),
      };

      const firestorePayload: Record<string, unknown> = {
        id,
        userId: record.userId,
        username: record.username,
        displayName: record.displayName,
        topic: record.topic,
        difficultyMode: record.difficultyMode,
        languageMode: record.languageMode,
        targetSetSize: record.targetSetSize,
        status: "assigned",
        assignedBy: record.assignedBy,
        assignedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (resolvedCourse.length >= 2) {
        firestorePayload.course = resolvedCourse;
      }
      if (resolvedSubject.length >= 2) {
        firestorePayload.subject = resolvedSubject;
      }

      toCommit.push({ id, payload: firestorePayload });
      created.push(record);
    }
  }

  if (toCommit.length === 0) {
    throw new Error(
      "All selected chapters are already actively assigned with the same difficulty."
    );
  }

  // Commit in chunks of 400 to stay safely below Firestore's 500-operation batch limit
  for (let i = 0; i < toCommit.length; i += 400) {
    const slice = toCommit.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const entry of slice) {
      batch.set(doc(db, "assignments", entry.id), entry.payload);
    }
    try {
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, "assignments");
    }
  }

  return { created, skipped };
}

export async function deleteAssignmentInDb(assignmentId: string): Promise<void> {
  const path = `assignments/${assignmentId}`;
  try {
    await deleteDoc(doc(db, "assignments", assignmentId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function reopenAssignmentInDb(assignmentId: string): Promise<void> {
  const path = `assignments/${assignmentId}`;
  try {
    const snap = await getDoc(doc(db, "assignments", assignmentId));
    if (!snap.exists()) throw new Error("Assignment not found.");
    const d = snap.data();
    const nextDoc: Record<string, unknown> = {
      id: d.id,
      userId: d.userId,
      username: d.username,
      displayName: d.displayName,
      topic: d.topic,
      difficultyMode: d.difficultyMode,
      languageMode: d.languageMode,
      targetSetSize: d.targetSetSize,
      status: "assigned",
      assignedBy: d.assignedBy,
      assignedAt: d.assignedAt,
      updatedAt: serverTimestamp(),
    };
    if (typeof d.course === "string" && d.course.length >= 2) {
      nextDoc.course = d.course;
    }
    if (typeof d.subject === "string" && d.subject.length >= 2) {
      nextDoc.subject = d.subject;
    }
    await setDoc(doc(db, "assignments", assignmentId), nextDoc);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function approveSubmittedAssignmentInDb(args: {
  assignmentId: string;
  adminUsername: string;
  comment?: string;
}): Promise<void> {
  const path = `assignments/${args.assignmentId}`;
  try {
    const snap = await getDoc(doc(db, "assignments", args.assignmentId));
    if (!snap.exists()) throw new Error("Submitted chapter not found.");
    const d = snap.data();
    const cleanComment = (args.comment || "").trim().slice(0, 600);
    const updatePayload: Record<string, unknown> = {
      status: "completed",
      reviewStatus: "approved",
      reviewedBy: args.adminUsername.slice(0, 80),
      reviewedAt: serverTimestamp(),
      payoutStatus: d.payoutStatus === "paid" ? "paid" : "unpaid",
      updatedAt: serverTimestamp(),
    };
    if (cleanComment.length > 0) {
      updatePayload.reviewComment = cleanComment;
    } else if (d.reviewComment) {
      updatePayload.reviewComment = "";
    }
    await updateDoc(doc(db, "assignments", args.assignmentId), updatePayload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function rejectSubmittedAssignmentInDb(args: {
  assignmentId: string;
  adminUsername: string;
  comment: string;
}): Promise<void> {
  const cleanComment = args.comment.trim().slice(0, 600);
  if (cleanComment.length < 3) {
    throw new Error(
      "Please enter a clear rejection comment so the operator knows what to fix."
    );
  }
  const path = `assignments/${args.assignmentId}`;
  try {
    const snap = await getDoc(doc(db, "assignments", args.assignmentId));
    if (!snap.exists()) throw new Error("Submitted chapter not found.");
    const d = snap.data();
    const nextRejectCount = Math.min(50, (Number(d.rejectionCount) || 0) + 1);
    await updateDoc(doc(db, "assignments", args.assignmentId), {
      status: "assigned",
      reviewStatus: "rejected",
      reviewComment: cleanComment,
      reviewedBy: args.adminUsername.slice(0, 80),
      reviewedAt: serverTimestamp(),
      rejectionCount: nextRejectCount,
      payoutStatus: "unpaid",
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function markAssignmentsPaidInDb(
  assignmentIds: string[],
  nextStatus: PayoutStatus = "paid"
): Promise<number> {
  const uniqueIds = Array.from(new Set(assignmentIds.filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  let updatedCount = 0;
  for (let i = 0; i < uniqueIds.length; i += 400) {
    const slice = uniqueIds.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const id of slice) {
      const payload: Record<string, unknown> = {
        payoutStatus: nextStatus,
        updatedAt: serverTimestamp(),
      };
      if (nextStatus === "paid") {
        payload.paidAt = serverTimestamp();
      }
      batch.update(doc(db, "assignments", id), payload);
    }
    try {
      await batch.commit();
      updatedCount += slice.length;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, "assignments");
    }
  }
  return updatedCount;
}

// =========================================================================
// GENERATED ARCHIVES & CHUNKED PAYLOADS (PERMANENT CLOUD STORAGE)
// =========================================================================

export function subscribeArchives(
  uid: string,
  isAdmin: boolean,
  onData: (archives: GeneratedArchiveSummary[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = "archives";
  const q = isAdmin
    ? query(collection(db, path), limit(150))
    : query(
        collection(db, path),
        where("sharedWithAdmin", "==", true),
        limit(150)
      );

  return onSnapshot(
    q,
    (snap) => {
      const list: GeneratedArchiveSummary[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          baseName: String(data.baseName || ""),
          xlsxFilename: String(data.xlsxFilename || ""),
          zipFilename: String(data.zipFilename || ""),
          topic: data.topic as ApprovedTopic,
          difficultyMode: (data.difficultyMode || "Easy") as DifficultyMode,
          startId: String(data.startId || "Q001"),
          endId: String(data.endId || "Q001"),
          uniqueQuestionCount: Number(data.uniqueQuestionCount) || 0,
          svgCount: Number(data.svgCount) || 0,
          createdAt: tsToIso(data.createdAt),
          source: data.source === "telegram" ? "telegram" : "studio",
          createdByUserId: String(data.createdByUserId || ""),
          createdByUsername: String(data.createdByUsername || ""),
          createdByName: String(data.createdByName || ""),
          sharedWithAdmin: Boolean(data.sharedWithAdmin),
          sharedAt: data.sharedAt ? tsToIso(data.sharedAt) : undefined,
        };
      });
      onData(sortByIsoDesc(list, (a) => a.createdAt));
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // logged
      }
    }
  );
}

function sanitizeQuestionRowForFirestore(q: QuestionRow): Record<string, string> {
  return {
    Question_ID: String(q.Question_ID || "").slice(0, 20),
    Course: String(q.Course || "JEE Main").slice(0, 40),
    Subject: String(
      q.Subject || getSubjectForTopic(String(q.Topic || ""))
    ).slice(0, 40),
    Sub_Subject: String(q.Sub_Subject || "").slice(0, 60),
    Topic: String(q.Topic || "Kinematics").slice(0, 100),
    Difficulty: String(q.Difficulty || "Medium").slice(0, 20),
    Language: String(q.Language || "en").slice(0, 10),
    Question: String(q.Question || "").slice(0, 4000),
    Option_A: String(q.Option_A || "").slice(0, 400),
    Option_B: String(q.Option_B || "").slice(0, 400),
    Option_C: String(q.Option_C || "").slice(0, 400),
    Option_D: String(q.Option_D || "").slice(0, 400),
    Correct_Ans: String(q.Correct_Ans || "A").slice(0, 4),
    Explanation: String(q.Explanation || "").slice(0, 5000),
    Image_File: String(q.Image_File || "").slice(0, 120),
    OptA_Image_File: String(q.OptA_Image_File || "").slice(0, 120),
    OptB_Image_File: String(q.OptB_Image_File || "").slice(0, 120),
    OptC_Image_File: String(q.OptC_Image_File || "").slice(0, 120),
    OptD_Image_File: String(q.OptD_Image_File || "").slice(0, 120),
    Explanation_Image_File: String(q.Explanation_Image_File || "").slice(0, 120),
    Also_Link_Courses: String(q.Also_Link_Courses || "").slice(0, 120),
    sourceRef: String(q.sourceRef || "").slice(0, 80),
    formulaNote: String(q.formulaNote || "").slice(0, 300),
  };
}

function buildPayloadChunks(
  questions: QuestionRow[],
  svgs: Record<string, string>
): Array<{
  chunkId: string;
  kind: "questions" | "svgs";
  index: number;
  questions?: Record<string, string>[];
  svgs?: Record<string, string>;
}> {
  const chunks: Array<{
    chunkId: string;
    kind: "questions" | "svgs";
    index: number;
    questions?: Record<string, string>[];
    svgs?: Record<string, string>;
  }> = [];

  const sanitizedQuestions = questions.map(sanitizeQuestionRowForFirestore);
  const Q_CHUNK_SIZE = 15;
  for (let i = 0; i < sanitizedQuestions.length; i += Q_CHUNK_SIZE) {
    const idx = Math.floor(i / Q_CHUNK_SIZE);
    chunks.push({
      chunkId: `questions_${idx}`,
      kind: "questions",
      index: idx,
      questions: sanitizedQuestions.slice(i, i + Q_CHUNK_SIZE),
    });
  }

  const svgEntries = Object.entries(svgs || {}).filter(
    ([k, v]) => typeof k === "string" && typeof v === "string" && k.trim() && v.trim()
  );
  const SVG_CHUNK_SIZE = 8;
  for (let i = 0; i < svgEntries.length; i += SVG_CHUNK_SIZE) {
    const idx = Math.floor(i / SVG_CHUNK_SIZE);
    const sliceObj: Record<string, string> = {};
    for (const [k, v] of svgEntries.slice(i, i + SVG_CHUNK_SIZE)) {
      sliceObj[k.slice(0, 120)] = v.slice(0, 80000);
    }
    chunks.push({
      chunkId: `svgs_${idx}`,
      kind: "svgs",
      index: idx,
      svgs: sliceObj,
    });
  }

  return chunks;
}

export async function saveArchiveAndCompleteAssignmentInDb(args: {
  user: SafePortalUser;
  questions: QuestionRow[];
  svgs: Record<string, string>;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  assignmentId?: string;
  shareWithAdmin?: boolean;
}): Promise<{
  archive: GeneratedArchiveSummary;
  nextStartId: string;
  completedAssignmentTopic?: ApprovedTopic;
}> {
  const { startId: rawStart, endId: rawEnd, uniqueCount } = getStartAndEndIds(
    args.questions,
    "Q001"
  );
  const startId = sanitizeQuestionId(rawStart, "Q001");
  const endId = sanitizeQuestionId(rawEnd, startId);
  const baseName = buildBundleBaseName(
    args.topic,
    args.difficultyMode,
    startId,
    endId
  ).slice(0, 180);
  const xlsxFilename = buildWorkbookFilename(
    args.topic,
    args.difficultyMode,
    startId,
    endId
  ).slice(0, 190);
  const zipFilename = buildZipFilename(
    args.topic,
    args.difficultyMode,
    startId,
    endId
  ).slice(0, 190);

  const archiveId = makeDocId("arch");
  const chunks = buildPayloadChunks(args.questions, args.svgs);
  const svgCount = Object.keys(args.svgs || {}).length;
  const isShared = args.shareWithAdmin !== false;
  const nextStartId = sanitizeQuestionId(getNextSequentialId(endId), "Q001");

  // Check if portalSettings/global exists before updating it in batch
  let settingsExist = false;
  try {
    const settingsSnap = await getDoc(doc(db, "portalSettings", "global"));
    settingsExist = settingsSnap.exists();
  } catch {
    settingsExist = false;
  }

  // Check if assignment exists & is still active so we can atomically complete it
  let activeAssignmentTopic: ApprovedTopic | undefined;
  let validAssignmentId: string | undefined;
  if (args.assignmentId) {
    try {
      const aSnap = await getDoc(doc(db, "assignments", args.assignmentId));
      if (
        aSnap.exists() &&
        aSnap.data().status === "assigned" &&
        aSnap.data().userId === args.user.id
      ) {
        validAssignmentId = args.assignmentId;
        activeAssignmentTopic = aSnap.data().topic as ApprovedTopic;
      }
    } catch {
      // skip if unavailable
    }
  }

  const batch = writeBatch(db);
  const archiveDocPayload: Record<string, unknown> = {
    id: archiveId,
    baseName,
    xlsxFilename,
    zipFilename,
    topic: args.topic.slice(0, 100),
    difficultyMode: args.difficultyMode,
    startId,
    endId,
    uniqueQuestionCount: Math.max(1, Math.min(200, uniqueCount)),
    svgCount: Math.max(0, Math.min(400, svgCount)),
    chunkCount: Math.max(1, Math.min(40, chunks.length)),
    source: "studio",
    createdByUserId: args.user.id,
    createdByUsername: args.user.username.slice(0, 48),
    createdByName: args.user.displayName.slice(0, 80),
    sharedWithAdmin: isShared,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (validAssignmentId) {
    archiveDocPayload.assignmentId = validAssignmentId;
  }
  if (isShared) {
    archiveDocPayload.sharedAt = serverTimestamp();
  }

  batch.set(doc(db, "archives", archiveId), archiveDocPayload);

  for (const ch of chunks) {
    const chunkPayload: Record<string, unknown> = {
      archiveId,
      createdByUserId: args.user.id,
      kind: ch.kind,
      index: ch.index,
      createdAt: serverTimestamp(),
    };
    if (ch.kind === "questions" && ch.questions) {
      chunkPayload.questions = ch.questions;
    } else if (ch.kind === "svgs" && ch.svgs) {
      chunkPayload.svgs = ch.svgs;
    }
    batch.set(
      doc(db, "archives", archiveId, "payloads", ch.chunkId),
      chunkPayload
    );
  }

  if (validAssignmentId) {
    batch.update(doc(db, "assignments", validAssignmentId), {
      status: "completed",
      difficultyMode: args.difficultyMode,
      reviewStatus: "pending_review",
      submittedQuestionCount: Math.max(1, Math.min(200, uniqueCount)),
      payoutStatus: "unpaid",
      completedAt: serverTimestamp(),
      completedArchiveId: archiveId,
      completedBaseName: baseName.slice(0, 160),
      completedQuestionRange: `${startId}-${endId}`.slice(0, 40),
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `archives/${archiveId}`);
  }

  // Advance global sequential Question_ID counter (best-effort after atomic submission succeeds)
  if (settingsExist) {
    try {
      await updateDoc(doc(db, "portalSettings", "global"), {
        nextGlobalStartId: nextStartId,
        updatedBy: args.user.id,
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal: archive and assignment completion already committed safely
    }
  }

  // Clean up any in-progress workspace draft for this user+chapter
  void clearWorkspaceDraftForUserInDb(args.user.id, validAssignmentId, args.topic);

  const nowIso = new Date().toISOString();
  return {
    archive: {
      id: archiveId,
      baseName,
      xlsxFilename,
      zipFilename,
      topic: args.topic,
      difficultyMode: args.difficultyMode,
      startId,
      endId,
      uniqueQuestionCount: uniqueCount,
      svgCount,
      createdAt: nowIso,
      source: "studio",
      createdByUserId: args.user.id,
      createdByUsername: args.user.username,
      createdByName: args.user.displayName,
      sharedWithAdmin: isShared,
      sharedAt: isShared ? nowIso : undefined,
    },
    nextStartId,
    completedAssignmentTopic: activeAssignmentTopic,
  };
}

export async function loadArchivePayloadFromDb(archiveId: string): Promise<{
  questions: QuestionRow[];
  svgs: Record<string, string>;
}> {
  const path = `archives/${archiveId}/payloads`;
  try {
    const snap = await getDocs(
      query(collection(db, "archives", archiveId, "payloads"), limit(45))
    );
    const qChunks: Array<{ index: number; rows: QuestionRow[] }> = [];
    const svgs: Record<string, string> = {};

    for (const d of snap.docs) {
      const data = d.data();
      if (data.kind === "questions" && Array.isArray(data.questions)) {
        qChunks.push({
          index: Number(data.index) || 0,
          rows: data.questions as QuestionRow[],
        });
      } else if (data.kind === "svgs" && data.svgs && typeof data.svgs === "object") {
        for (const [k, v] of Object.entries(data.svgs as Record<string, unknown>)) {
          if (typeof v === "string") svgs[k] = v;
        }
      }
    }

    qChunks.sort((a, b) => a.index - b.index);
    const questions = qChunks.flatMap((c) => c.rows);
    return { questions, svgs };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function markArchiveSharedInDb(archiveId: string): Promise<void> {
  const path = `archives/${archiveId}`;
  try {
    await updateDoc(doc(db, "archives", archiveId), {
      sharedWithAdmin: true,
      sharedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteArchiveInDb(archiveId: string): Promise<void> {
  const path = `archives/${archiveId}`;
  try {
    const chunksSnap = await getDocs(
      query(collection(db, "archives", archiveId, "payloads"), limit(45))
    );
    const batch = writeBatch(db);
    for (const ch of chunksSnap.docs) {
      batch.delete(ch.ref);
    }
    batch.delete(doc(db, "archives", archiveId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// =========================================================================
// LIVE CONTRIBUTOR WORKSPACE DRAFTS
// =========================================================================

function getStableDraftId(userId: string, assignmentId?: string): string {
  const raw = assignmentId ? `draft_${userId}_${assignmentId}` : `draft_${userId}`;
  return raw.replace(/[^a-zA-Z0-9_\-]/g, "_").slice(0, 120);
}

export function subscribeWorkspaceDrafts(
  uid: string,
  isAdmin: boolean,
  onData: (drafts: WorkspaceDraftSummary[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = "workspaceDrafts";
  const q = isAdmin
    ? query(collection(db, path), limit(100))
    : query(collection(db, path), where("userId", "==", uid), limit(30));

  return onSnapshot(
    q,
    (snap) => {
      const list: WorkspaceDraftSummary[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          userId: String(data.userId || ""),
          username: String(data.username || ""),
          displayName: String(data.displayName || ""),
          assignmentId: data.assignmentId ? String(data.assignmentId) : undefined,
          topic: data.topic as ApprovedTopic,
          difficultyMode: (data.difficultyMode || "Easy") as DifficultyMode,
          startId: String(data.startId || "Q001"),
          endId: String(data.endId || "Q001"),
          uniqueQuestionCount: Number(data.uniqueQuestionCount) || 0,
          targetSetSize: Number(data.targetSetSize) || 20,
          svgCount: Number(data.svgCount) || 0,
          updatedAt: tsToIso(data.updatedAt),
        };
      });
      onData(sortByIsoDesc(list, (d) => d.updatedAt));
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // logged
      }
    }
  );
}

export async function saveWorkspaceDraftInDb(args: {
  user: SafePortalUser;
  assignmentId?: string;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  targetSetSize: number;
  questions: QuestionRow[];
  svgs: Record<string, string>;
}): Promise<void> {
  const draftId = getStableDraftId(args.user.id, args.assignmentId);
  const path = `workspaceDrafts/${draftId}`;

  if (args.questions.length === 0) {
    await deleteWorkspaceDraftInDb(draftId);
    return;
  }

  const { startId, endId, uniqueCount } = getStartAndEndIds(
    args.questions,
    "Q001"
  );
  const chunks = buildPayloadChunks(args.questions, args.svgs);
  const svgCount = Object.keys(args.svgs || {}).length;

  try {
    const draftRef = doc(db, "workspaceDrafts", draftId);
    const existingSnap = await getDoc(draftRef);
    const batch = writeBatch(db);

    if (!existingSnap.exists()) {
      const createPayload: Record<string, unknown> = {
        id: draftId,
        userId: args.user.id,
        username: args.user.username.slice(0, 48),
        displayName: args.user.displayName.slice(0, 80),
        topic: args.topic.slice(0, 100),
        difficultyMode: args.difficultyMode,
        startId: String(startId || "Q001").slice(0, 16),
        endId: String(endId || "Q001").slice(0, 16),
        uniqueQuestionCount: Math.max(1, Math.min(200, uniqueCount)),
        targetSetSize: Math.max(1, Math.min(200, Math.round(args.targetSetSize || 20))),
        svgCount: Math.max(0, Math.min(400, svgCount)),
        chunkCount: Math.max(1, Math.min(40, chunks.length)),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (args.assignmentId) {
        createPayload.assignmentId = args.assignmentId.slice(0, 128);
      }
      batch.set(draftRef, createPayload);
    } else {
      const updatePayload: Record<string, unknown> = {
        topic: args.topic.slice(0, 100),
        difficultyMode: args.difficultyMode,
        startId: String(startId || "Q001").slice(0, 16),
        endId: String(endId || "Q001").slice(0, 16),
        uniqueQuestionCount: Math.max(1, Math.min(200, uniqueCount)),
        targetSetSize: Math.max(1, Math.min(200, Math.round(args.targetSetSize || 20))),
        svgCount: Math.max(0, Math.min(400, svgCount)),
        chunkCount: Math.max(1, Math.min(40, chunks.length)),
        updatedAt: serverTimestamp(),
      };
      if (args.assignmentId) {
        updatePayload.assignmentId = args.assignmentId.slice(0, 128);
      }
      batch.update(draftRef, updatePayload);
    }

    if (existingSnap.exists()) {
      const existingChunksSnap = await getDocs(
        query(collection(db, "workspaceDrafts", draftId, "payloads"), limit(45))
      );
      const nextChunkIds = new Set(chunks.map((c) => c.chunkId));
      for (const oldChunk of existingChunksSnap.docs) {
        if (!nextChunkIds.has(oldChunk.id)) {
          batch.delete(oldChunk.ref);
        }
      }
    }

    for (const ch of chunks) {
      const chunkPayload: Record<string, unknown> = {
        draftId,
        userId: args.user.id,
        kind: ch.kind,
        index: ch.index,
        updatedAt: serverTimestamp(),
      };
      if (ch.kind === "questions" && ch.questions) {
        chunkPayload.questions = ch.questions;
      } else if (ch.kind === "svgs" && ch.svgs) {
        chunkPayload.svgs = ch.svgs;
      }
      batch.set(
        doc(db, "workspaceDrafts", draftId, "payloads", ch.chunkId),
        chunkPayload
      );
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function loadWorkspaceDraftPayloadFromDb(draftId: string): Promise<{
  draft: WorkspaceDraftSummary;
  questions: QuestionRow[];
  svgs: Record<string, string>;
} | null> {
  const path = `workspaceDrafts/${draftId}`;
  try {
    const parentSnap = await getDoc(doc(db, "workspaceDrafts", draftId));
    if (!parentSnap.exists()) return null;
    const d = parentSnap.data();
    const chunksSnap = await getDocs(
      query(collection(db, "workspaceDrafts", draftId, "payloads"), limit(45))
    );
    const qChunks: Array<{ index: number; rows: QuestionRow[] }> = [];
    const svgs: Record<string, string> = {};
    for (const ch of chunksSnap.docs) {
      const data = ch.data();
      if (data.kind === "questions" && Array.isArray(data.questions)) {
        qChunks.push({
          index: Number(data.index) || 0,
          rows: data.questions as QuestionRow[],
        });
      } else if (data.kind === "svgs" && data.svgs && typeof data.svgs === "object") {
        for (const [k, v] of Object.entries(data.svgs as Record<string, unknown>)) {
          if (typeof v === "string") svgs[k] = v;
        }
      }
    }
    qChunks.sort((a, b) => a.index - b.index);
    return {
      draft: {
        id: String(d.id || draftId),
        userId: String(d.userId || ""),
        username: String(d.username || ""),
        displayName: String(d.displayName || ""),
        assignmentId: d.assignmentId ? String(d.assignmentId) : undefined,
        topic: d.topic as ApprovedTopic,
        difficultyMode: (d.difficultyMode || "Easy") as DifficultyMode,
        startId: String(d.startId || "Q001"),
        endId: String(d.endId || "Q001"),
        uniqueQuestionCount: Number(d.uniqueQuestionCount) || 0,
        targetSetSize: Number(d.targetSetSize) || 20,
        svgCount: Number(d.svgCount) || 0,
        updatedAt: tsToIso(d.updatedAt),
      },
      questions: qChunks.flatMap((c) => c.rows),
      svgs,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function deleteWorkspaceDraftInDb(draftId: string): Promise<void> {
  const path = `workspaceDrafts/${draftId}`;
  try {
    const parentRef = doc(db, "workspaceDrafts", draftId);
    const parentSnap = await getDoc(parentRef);
    if (!parentSnap.exists()) return;
    const chunksSnap = await getDocs(
      query(collection(db, "workspaceDrafts", draftId, "payloads"), limit(45))
    );
    const batch = writeBatch(db);
    for (const ch of chunksSnap.docs) {
      batch.delete(ch.ref);
    }
    batch.delete(parentRef);
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

async function clearWorkspaceDraftForUserInDb(
  userId: string,
  assignmentId?: string,
  topic?: ApprovedTopic
): Promise<void> {
  try {
    const snap = await getDocs(
      query(
        collection(db, "workspaceDrafts"),
        where("userId", "==", userId),
        limit(30)
      )
    );
    for (const d of snap.docs) {
      const data = d.data();
      if (
        (assignmentId && data.assignmentId === assignmentId) ||
        (topic && data.topic === topic)
      ) {
        await deleteWorkspaceDraftInDb(d.id);
      }
    }
  } catch {
    // non-fatal cleanup
  }
}

// =========================================================================
// CHAPTER ISSUE REQUESTS
// =========================================================================

export function subscribeIssueRequests(
  uid: string,
  isAdmin: boolean,
  onData: (requests: ChapterIssueRequest[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = "issueRequests";
  const q = isAdmin
    ? query(collection(db, path), limit(150))
    : query(collection(db, path), where("userId", "==", uid), limit(50));

  return onSnapshot(
    q,
    (snap) => {
      const list: ChapterIssueRequest[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          userId: String(data.userId || ""),
          username: String(data.username || ""),
          displayName: String(data.displayName || ""),
          assignmentId: data.assignmentId ? String(data.assignmentId) : undefined,
          topic: data.topic as ApprovedTopic,
          issueType: (data.issueType || "wrong_chapter") as IssueType,
          requestedTopic: data.requestedTopic
            ? (data.requestedTopic as ApprovedTopic)
            : undefined,
          reason: String(data.reason || ""),
          status: (data.status || "pending") as ChapterIssueRequest["status"],
          createdAt: tsToIso(data.createdAt),
          resolvedAt: data.resolvedAt ? tsToIso(data.resolvedAt) : undefined,
          adminNote: data.adminNote ? String(data.adminNote) : undefined,
        };
      });
      onData(sortByIsoDesc(list, (r) => r.createdAt));
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // logged
      }
    }
  );
}

export async function createIssueRequestInDb(args: {
  user: SafePortalUser;
  assignmentId?: string;
  topic: ApprovedTopic;
  issueType: IssueType;
  requestedTopic?: ApprovedTopic;
  reason: string;
}): Promise<void> {
  const cleanReason = args.reason.trim().slice(0, 600);
  if (cleanReason.length < 4) {
    throw new Error("Please describe what went wrong with this chapter.");
  }
  const id = makeDocId("req");
  const payload: Record<string, unknown> = {
    id,
    userId: args.user.id,
    username: args.user.username.slice(0, 48),
    displayName: args.user.displayName.slice(0, 80),
    topic: args.topic.slice(0, 100),
    issueType: args.issueType,
    reason: cleanReason,
    status: "pending",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (args.assignmentId) {
    payload.assignmentId = args.assignmentId.slice(0, 128);
  }
  if (args.requestedTopic) {
    payload.requestedTopic = args.requestedTopic.slice(0, 100);
  }
  try {
    await setDoc(doc(db, "issueRequests", id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `issueRequests/${id}`);
  }
}

export async function resolveIssueRequestInDb(args: {
  reqItem: ChapterIssueRequest;
  action: "reopen" | "reassign" | "resolve";
  newTopic?: ApprovedTopic;
  adminNote?: string;
  adminUsername: string;
  defaultTargetSetSize: number;
  allAssignments: TopicAssignment[];
}): Promise<void> {
  const { reqItem, action, newTopic, adminNote, adminUsername, defaultTargetSetSize, allAssignments } = args;
  const cleanNote = (adminNote || "").trim().slice(0, 400);
  let nextStatus: ChapterIssueRequest["status"] = "resolved";

  if (action === "reopen") {
    nextStatus = "approved_reopened";
    const existing =
      (reqItem.assignmentId &&
        allAssignments.find((a) => a.id === reqItem.assignmentId)) ||
      allAssignments.find(
        (a) => a.userId === reqItem.userId && a.topic === reqItem.topic
      );
    if (existing) {
      await reopenAssignmentInDb(existing.id);
    } else {
      await createBulkAssignmentsInDb({
        targets: [
          {
            id: reqItem.userId,
            username: reqItem.username,
            displayName: reqItem.displayName,
          },
        ],
        topics: [reqItem.topic],
        difficultyMode: "Easy",
        languageMode: "en",
        targetSetSize: defaultTargetSetSize,
        assignedBy: adminUsername,
        existingAssignments: allAssignments,
      });
    }
  } else if (action === "reassign") {
    const targetTopic = newTopic || reqItem.requestedTopic || reqItem.topic;
    nextStatus = "approved_reassigned";
    const existing = reqItem.assignmentId
      ? allAssignments.find((a) => a.id === reqItem.assignmentId)
      : undefined;
    if (existing) {
      const snap = await getDoc(doc(db, "assignments", existing.id));
      if (snap.exists()) {
        const d = snap.data();
        const reassignedCourse = getCourseForTopic(targetTopic).slice(0, 60);
        const reassignedSubject = getSubjectForTopic(targetTopic).slice(0, 60);
        const reassignedPayload: Record<string, unknown> = {
          id: d.id,
          userId: d.userId,
          username: d.username,
          displayName: d.displayName,
          topic: targetTopic.slice(0, 100),
          difficultyMode: d.difficultyMode,
          languageMode: d.languageMode,
          targetSetSize: d.targetSetSize,
          status: "assigned",
          assignedBy: d.assignedBy,
          assignedAt: d.assignedAt,
          updatedAt: serverTimestamp(),
        };
        if (reassignedCourse.length >= 2) {
          reassignedPayload.course = reassignedCourse;
        }
        if (reassignedSubject.length >= 2) {
          reassignedPayload.subject = reassignedSubject;
        }
        await setDoc(doc(db, "assignments", existing.id), reassignedPayload);
      }
    } else {
      await createBulkAssignmentsInDb({
        targets: [
          {
            id: reqItem.userId,
            username: reqItem.username,
            displayName: reqItem.displayName,
          },
        ],
        topics: [targetTopic],
        difficultyMode: "Easy",
        languageMode: "en",
        targetSetSize: defaultTargetSetSize,
        assignedBy: adminUsername,
        existingAssignments: allAssignments,
      });
    }
  }

  const updatePayload: Record<string, unknown> = {
    status: nextStatus,
    resolvedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (cleanNote) {
    updatePayload.adminNote = cleanNote;
  }

  try {
    await updateDoc(doc(db, "issueRequests", reqItem.id), updatePayload);
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.UPDATE,
      `issueRequests/${reqItem.id}`
    );
  }
}

// =========================================================================
// LIVE ACTIVITY LOG (APPEND-ONLY AUDIT TRAIL)
// =========================================================================

export function subscribeActivityLogs(
  onData: (logs: ActivityLogEntry[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = "activityLogs";
  const q = query(collection(db, path), limit(250));
  return onSnapshot(
    q,
    (snap) => {
      const list: ActivityLogEntry[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          timestamp: tsToIso(data.createdAt),
          userId: String(data.userId || ""),
          username: String(data.username || ""),
          displayName: String(data.displayName || ""),
          role: data.role === "admin" ? "admin" : "contributor",
          action: (data.action || "login") as ActivityLogAction,
          summary: String(data.summary || ""),
          chapter: data.chapter ? String(data.chapter) : undefined,
          details: data.details ? String(data.details) : undefined,
        };
      });
      onData(sortByIsoDesc(list, (l) => l.timestamp));
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // logged
      }
    }
  );
}

export async function recordActivityLogInDb(args: {
  user: Pick<SafePortalUser, "id" | "username" | "displayName" | "role">;
  action: ActivityLogAction;
  summary: string;
  chapter?: string;
  details?: string;
}): Promise<void> {
  const id = makeDocId("act");
  const payload: Record<string, unknown> = {
    id,
    userId: args.user.id,
    username: args.user.username.slice(0, 48),
    displayName: args.user.displayName.slice(0, 80),
    role: args.user.role,
    action: args.action.slice(0, 48),
    summary: String(args.summary || "Activity").trim().slice(0, 260) || "Activity",
    createdAt: serverTimestamp(),
  };
  if (args.chapter?.trim()) {
    payload.chapter = args.chapter.trim().slice(0, 120);
  }
  if (args.details?.trim()) {
    payload.details = args.details.trim().slice(0, 400);
  }
  try {
    await setDoc(doc(db, "activityLogs", id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `activityLogs/${id}`);
  }
}

export async function clearActivityLogsInDb(): Promise<void> {
  const path = "activityLogs";
  try {
    const snap = await getDocs(query(collection(db, path), limit(250)));
    const batch = writeBatch(db);
    for (const d of snap.docs) {
      batch.delete(d.ref);
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// =========================================================================
// ADMIN-MANAGED COURSE > SUBJECT > CHAPTER CATALOG
// =========================================================================

export function subscribeCatalogChapters(
  onData: (chapters: CatalogChapter[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const path = "catalogChapters";
  const q = query(collection(db, path), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      const list: CatalogChapter[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          course: String(data.course || "JEE Main"),
          subject: String(data.subject || "Physics"),
          chapter: String(data.chapter || ""),
          code: data.code ? String(data.code) : undefined,
          defaultHardSetSize:
            typeof data.defaultHardSetSize === "number"
              ? data.defaultHardSetSize
              : undefined,
          builtIn: false,
          createdBy: data.createdBy ? String(data.createdBy) : undefined,
          createdAt: tsToIso(data.createdAt),
        };
      });
      list.sort((a, b) =>
        (a.createdAt || "").localeCompare(b.createdAt || "")
      );
      onData(list);
    },
    (error) => {
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch {
        // logged
      }
    }
  );
}

export async function addCatalogChaptersInDb(args: {
  course: string;
  subject: string;
  chapters: Array<{ chapter: string; code?: string }>;
  defaultHardSetSize?: number;
  createdByUid: string;
  existingChapters: CatalogChapter[];
}): Promise<{ created: CatalogChapter[]; skipped: string[] }> {
  const cleanCourse = args.course.trim().slice(0, 60);
  const cleanSubject = args.subject.trim().slice(0, 60);
  if (cleanCourse.length < 2) {
    throw new Error("Course name must be at least 2 characters.");
  }
  if (cleanSubject.length < 2) {
    throw new Error("Subject name must be at least 2 characters.");
  }

  const existingKeys = new Set<string>();
  for (const item of [...BUILT_IN_CATALOG_CHAPTERS, ...args.existingChapters]) {
    existingKeys.add(
      `${item.course.trim().toLowerCase()}::${item.subject
        .trim()
        .toLowerCase()}::${item.chapter.trim().toLowerCase()}`
    );
  }

  const created: CatalogChapter[] = [];
  const skipped: string[] = [];
  const toWrite: Array<{ id: string; payload: Record<string, unknown>; item: CatalogChapter }> = [];

  for (const raw of args.chapters) {
    const cleanChapter = raw.chapter.replace(/\s+/g, " ").trim().slice(0, 100);
    if (cleanChapter.length < 2) continue;
    const key = `${cleanCourse.toLowerCase()}::${cleanSubject.toLowerCase()}::${cleanChapter.toLowerCase()}`;
    if (existingKeys.has(key)) {
      skipped.push(cleanChapter);
      continue;
    }
    existingKeys.add(key);

    const id = makeDocId("cat");
    const cleanCode = raw.code?.trim().slice(0, 24) || "";
    const hardSize =
      typeof args.defaultHardSetSize === "number" &&
      args.defaultHardSetSize >= 1 &&
      args.defaultHardSetSize <= 200
        ? Math.round(args.defaultHardSetSize)
        : undefined;

    const payload: Record<string, unknown> = {
      id,
      course: cleanCourse,
      subject: cleanSubject,
      chapter: cleanChapter,
      createdBy: args.createdByUid.slice(0, 128),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (cleanCode) {
      payload.code = cleanCode;
    }
    if (hardSize !== undefined) {
      payload.defaultHardSetSize = hardSize;
    }

    toWrite.push({
      id,
      payload,
      item: {
        id,
        course: cleanCourse,
        subject: cleanSubject,
        chapter: cleanChapter,
        code: cleanCode || undefined,
        defaultHardSetSize: hardSize,
        builtIn: false,
        createdBy: args.createdByUid,
        createdAt: new Date().toISOString(),
      },
    });
  }

  // Commit in chunks of 400 (Firestore batch limit is 500)
  for (let i = 0; i < toWrite.length; i += 400) {
    const slice = toWrite.slice(i, i + 400);
    const batch = writeBatch(db);
    for (const entry of slice) {
      batch.set(doc(db, "catalogChapters", entry.id), entry.payload);
    }
    try {
      await batch.commit();
      created.push(...slice.map((e) => e.item));
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, "catalogChapters");
    }
  }

  return { created, skipped };
}

export async function deleteCatalogChapterInDb(
  chapterId: string
): Promise<void> {
  try {
    await deleteDoc(doc(db, "catalogChapters", chapterId));
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `catalogChapters/${chapterId}`
    );
  }
}
