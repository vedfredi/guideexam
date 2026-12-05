# Security Specification — JEE Main Physics Ingestion Portal (Firestore)

## 1. Data Invariants

1. **Verified Identity Gate**: Every authenticated read/write requires `request.auth != null && request.auth.token.email_verified == true`.
2. **No Self-Assigned Privileges**: A contributor creating or updating `/users/{uid}` can NEVER set `role: "admin"` or create a document in `/admins/{uid}`. Only the bootstrapped admin (`dr.fredibar@gmail.com` with `email_verified == true`) or an existing `/admins/{uid}` member holds admin privileges.
3. **PII Isolation**: User email addresses are strictly isolated inside `/users/{userId}/private/info` and are unreadable (`PERMISSION_DENIED`) to any other non-admin user.
4. **Master Gate on Subcollections**: Every read/write to `/archives/{archiveId}/payloads/{chunkId}` and `/workspaceDrafts/{draftId}/payloads/{chunkId}` verifies parent document existence and ownership/visibility using `get()`.
5. **Atomicity on Completion**: A contributor transitioning `/assignments/{assignmentId}` from `status: "assigned"` to `status: "completed"` MUST write the linked `/archives/{completedArchiveId}` document in the same batch (`existsAfter()`).
6. **Terminal State Locking**: Once `/assignments/{assignmentId}` reaches `status: "completed"` or `/issueRequests/{requestId}` leaves `status: "pending"`, non-admin users can NEVER mutate it again.
7. **Strict Server Timestamps**: `createdAt`, `assignedAt`, `updatedAt`, `sharedAt`, and `resolvedAt` MUST equal `request.time` when written.
8. **Path ID & Payload Bounding**: All document IDs are checked by `isValidId()` (`<= 128` chars, `^[a-zA-Z0-9_\-]+$`), every string has a `.size()` ceiling, and every array (`questions`) is strictly bounded (`<= 25` items per chunk) with first-element type checks.
9. **Append-Only Activity Logs**: `/activityLogs/{logId}` cannot be updated by anyone (`allow update: if false`), can only be created for `incoming().userId == request.auth.uid`, and can only be listed or cleared by Admin (or own logs listed by user).
10. **Secure List Queries**: No `allow list: if isSignedIn();` rules exist. Every `allow list` enforces `isAdmin()` or evaluates `resource.data` against `request.auth.uid` / `sharedWithAdmin == true`.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Vector | Target Path | Malicious Payload / Scenario | Expected Result |
|---|--------------|-------------|------------------------------|-----------------|
| 1 | **Privilege Escalation on Signup** | `/users/{uid}` (create) | `{ uid, username: "hacker", displayName: "H", role: "admin", active: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }` by non-admin | `PERMISSION_DENIED` |
| 2 | **Shadow / Ghost Field Injection** | `/assignments/{id}` (create) | Valid assignment payload + ghost key `isApprovedByAdmin: true` | `PERMISSION_DENIED` |
| 3 | **Email Spoofing (Unverified Admin)** | `/admins/{uid}` (create) | Auth token with `email: "dr.fredibar@gmail.com"`, `email_verified: false` | `PERMISSION_DENIED` |
| 4 | **PII Blanket Read Leak** | `/users/{victimUid}/private/info` (get) | Authenticated contributor reading another user's private email doc | `PERMISSION_DENIED` |
| 5 | **Identity Spoofing on Archive** | `/archives/{id}` (create) | Contributor sets `createdByUserId: "otherUserUid"` | `PERMISSION_DENIED` |
| 6 | **Terminal State Bypass** | `/assignments/{id}` (update) | Contributor tries to revert a `status: "completed"` assignment back to `status: "assigned"` | `PERMISSION_DENIED` |
| 7 | **Orphaned Completion (No Atomic Archive)** | `/assignments/{id}` (update) | Contributor sets `status: "completed"` with non-existent `completedArchiveId: "fake_id"` without creating the archive in the same batch | `PERMISSION_DENIED` |
| 8 | **ID Poisoning (1.5KB Junk ID)** | `/workspaceDrafts/{1500-char-id}` (create) | Document ID exceeding 128 chars or containing spaces/slashes | `PERMISSION_DENIED` |
| 9 | **Client Timestamp Forgery** | `/activityLogs/{id}` (create) | `createdAt: new Date("2020-01-01")` instead of `serverTimestamp()` | `PERMISSION_DENIED` |
| 10 | **Immutable Field Tampering** | `/archives/{id}` (update) | Contributor attempts to change `createdByUserId` or `topic` during Share action | `PERMISSION_DENIED` |
| 11 | **Audit Log Tampering** | `/activityLogs/{id}` (update / delete) | Contributor attempts to edit or delete an activity log entry | `PERMISSION_DENIED` |
| 12 | **Unbounded Array / Payload Poisoning** | `/archives/{id}/payloads/questions_0` (create) | `questions` list with 30 elements (> 25 cap) or non-map element `[123]` | `PERMISSION_DENIED` |
