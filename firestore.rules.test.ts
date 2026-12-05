/**
 * Security Rules Verification Specification — Dirty Dozen Test Suite
 *
 * Run against the Firebase Firestore Rules Emulator with `@firebase/rules-unit-testing`
 * to verify all 12 adversarial payloads return PERMISSION_DENIED.
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  actor: "contributor" | "unverifiedAdminSpoof" | "otherContributor";
  operation: "create" | "update" | "get" | "delete";
  path: string;
  payload?: Record<string, unknown>;
  expected: "PERMISSION_DENIED";
  enforcedBy: string;
}

export const DIRTY_DOZEN_PAYLOADS: DirtyDozenCase[] = [
  {
    id: 1,
    name: "Privilege Escalation on Signup",
    actor: "contributor",
    operation: "create",
    path: "/users/contrib_1",
    payload: {
      uid: "contrib_1",
      username: "contrib_1",
      displayName: "Contributor",
      role: "admin",
      active: true,
    },
    expected: "PERMISSION_DENIED",
    enforcedBy: "users allow create mandates incoming().role == 'contributor' unless isAdmin()",
  },
  {
    id: 2,
    name: "Shadow Field Injection",
    actor: "contributor",
    operation: "create",
    path: "/assignments/asgn_shadow_1",
    payload: {
      id: "asgn_shadow_1",
      userId: "contrib_1",
      username: "contrib_1",
      displayName: "Contributor",
      topic: "Kinematics",
      difficultyMode: "Easy",
      languageMode: "en",
      targetSetSize: 20,
      status: "assigned",
      assignedBy: "contrib_1",
      isApprovedByAdmin: true,
    },
    expected: "PERMISSION_DENIED",
    enforcedBy: "isValidAssignment enforces data.keys().hasOnly(...) allowlist",
  },
  {
    id: 3,
    name: "Email Spoofing with Unverified Email",
    actor: "unverifiedAdminSpoof",
    operation: "create",
    path: "/admins/spoof_uid",
    payload: { uid: "spoof_uid", role: "admin", grantedBy: "spoof_uid" },
    expected: "PERMISSION_DENIED",
    enforcedBy: "isBootstrappedAdmin requires request.auth.token.email_verified == true",
  },
  {
    id: 4,
    name: "Cross-User PII Leak",
    actor: "otherContributor",
    operation: "get",
    path: "/users/contrib_1/private/info",
    expected: "PERMISSION_DENIED",
    enforcedBy: "users/{userId}/private/{docId} restricts get to isOwner(userId) || isAdmin()",
  },
  {
    id: 5,
    name: "Identity Spoofing on Archive Create",
    actor: "contributor",
    operation: "create",
    path: "/archives/arch_spoof_1",
    payload: {
      id: "arch_spoof_1",
      createdByUserId: "victim_uid",
    },
    expected: "PERMISSION_DENIED",
    enforcedBy: "isValidArchive enforces incoming().createdByUserId == request.auth.uid",
  },
  {
    id: 6,
    name: "Terminal State Bypass on Completed Assignment",
    actor: "contributor",
    operation: "update",
    path: "/assignments/asgn_completed_1",
    payload: { status: "assigned" },
    expected: "PERMISSION_DENIED",
    enforcedBy: "assignments allow update requires existing().status == 'assigned' for non-admin",
  },
  {
    id: 7,
    name: "Orphaned Assignment Completion without Atomic Archive",
    actor: "contributor",
    operation: "update",
    path: "/assignments/asgn_active_1",
    payload: {
      status: "completed",
      completedArchiveId: "nonexistent_archive",
    },
    expected: "PERMISSION_DENIED",
    enforcedBy: "assignments completion action enforces existsAfter(/databases/$(database)/documents/archives/$(incoming().completedArchiveId))",
  },
  {
    id: 8,
    name: "ID Poisoning (Oversized Document ID)",
    actor: "contributor",
    operation: "create",
    path: `/workspaceDrafts/${"a".repeat(200)}`,
    payload: { id: "a".repeat(200) },
    expected: "PERMISSION_DENIED",
    enforcedBy: "isValidId(draftId) caps ID at 128 chars and matches ^[a-zA-Z0-9_\\-]+$",
  },
  {
    id: 9,
    name: "Client Timestamp Forgery",
    actor: "contributor",
    operation: "create",
    path: "/activityLogs/act_fake_ts",
    payload: {
      id: "act_fake_ts",
      userId: "contrib_1",
      createdAt: "2020-01-01T00:00:00Z",
    },
    expected: "PERMISSION_DENIED",
    enforcedBy: "activityLogs allow create requires incoming().createdAt == request.time",
  },
  {
    id: 10,
    name: "Immutable Field Tampering During Share Update",
    actor: "contributor",
    operation: "update",
    path: "/archives/arch_1",
    payload: {
      sharedWithAdmin: true,
      topic: "Thermodynamics",
    },
    expected: "PERMISSION_DENIED",
    enforcedBy: "archives Share action checks affectedKeys().hasOnly(['sharedWithAdmin', 'sharedAt', 'updatedAt'])",
  },
  {
    id: 11,
    name: "Audit Log Tampering / Deletion by Contributor",
    actor: "contributor",
    operation: "delete",
    path: "/activityLogs/act_1",
    expected: "PERMISSION_DENIED",
    enforcedBy: "activityLogs sets allow update: if false and allow delete: if isAdmin()",
  },
  {
    id: 12,
    name: "Unbounded Array / Type Poisoning in Payload Chunk",
    actor: "contributor",
    operation: "create",
    path: "/archives/arch_1/payloads/questions_0",
    payload: {
      archiveId: "arch_1",
      createdByUserId: "contrib_1",
      kind: "questions",
      index: 0,
      questions: [123],
    },
    expected: "PERMISSION_DENIED",
    enforcedBy: "isValidArchiveChunk caps questions.size() <= 25 and enforces questions[0] is map",
  },
];
