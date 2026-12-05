import crypto from "crypto";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  APPROVED_TOPICS,
  type ApprovedTopic,
  type DifficultyMode,
} from "../src/data/physicsPresets.ts";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export type UserRole = "admin" | "contributor";

export interface PortalUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  passwordHash: string;
  passwordSalt: string;
  telegramChatId?: string;
  telegramLinkCode: string;
  active: boolean;
  createdAt: string;
}

export interface SafePortalUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  telegramChatId?: string;
  telegramLinkCode: string;
  active: boolean;
  createdAt: string;
}

export interface TopicAssignment {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  languageMode: "en" | "en+hi";
  targetSetSize: number;
  status: "assigned" | "completed";
  assignedAt: string;
  assignedBy: string;
  completedAt?: string;
  completedArchiveId?: string;
  completedBaseName?: string;
  completedQuestionRange?: string;
}

export type IssueType =
  | "wrong_chapter"
  | "reopen_completed"
  | "reassign_topic"
  | "other";

export type IssueStatus =
  | "pending"
  | "approved_reopened"
  | "approved_reassigned"
  | "resolved";

export interface ChapterIssueRequest {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  assignmentId?: string;
  topic: ApprovedTopic;
  issueType: IssueType;
  requestedTopic?: ApprovedTopic;
  reason: string;
  status: IssueStatus;
  createdAt: string;
  resolvedAt?: string;
  adminNote?: string;
}

export interface PortalSettings {
  adminTelegramChatId: string;
  botUsername: string;
}

export type ActivityLogAction =
  | "login"
  | "logout"
  | "user_created"
  | "user_updated"
  | "user_deleted"
  | "chapter_assigned"
  | "chapter_bulk_assigned"
  | "chapter_deleted"
  | "chapter_reopened"
  | "chapter_completed"
  | "file_pasted"
  | "file_uploaded"
  | "file_removed"
  | "questions_extracted"
  | "question_deleted"
  | "svg_generated"
  | "archive_created"
  | "archive_downloaded"
  | "archive_shared"
  | "archive_deleted"
  | "issue_reported"
  | "issue_resolved"
  | "rules_updated";

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  userId: string;
  username: string;
  displayName: string;
  role: UserRole;
  action: ActivityLogAction;
  summary: string;
  chapter?: string;
  details?: string;
}

interface PersistedRbacState {
  users: PortalUser[];
  assignments: TopicAssignment[];
  issueRequests: ChapterIssueRequest[];
  activityLogs: ActivityLogEntry[];
  settings: PortalSettings;
}

const DEFAULT_DATA_DIR = path.resolve(__dirname, "..");
export const DATA_DIR = path.resolve(
  process.env.DATA_DIR?.trim() || DEFAULT_DATA_DIR
);

function ensureDataDirExists(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch {
    // non-fatal directory creation failure
  }
}

ensureDataDirExists();

const RBAC_STORE_PATH = path.join(DATA_DIR, ".portal_rbac_store.json");
const SESSION_KEY_PATH = path.join(DATA_DIR, ".portal_session_key");

function loadOrCreateSessionSigningKey(): string {
  const envSecret = process.env.SESSION_SECRET?.trim();
  if (envSecret && envSecret.length >= 16) return envSecret;
  try {
    if (fs.existsSync(SESSION_KEY_PATH)) {
      const existing = fs.readFileSync(SESSION_KEY_PATH, "utf8").trim();
      if (existing.length >= 32) return existing;
    }
    ensureDataDirExists();
    const generated = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(SESSION_KEY_PATH, generated, { encoding: "utf8", mode: 0o600 });
    return generated;
  } catch {
    return crypto.randomBytes(32).toString("hex");
  }
}

// Session signing key: read from process.env or server-local 0600 key file
const SESSION_SIGNING_KEY = loadOrCreateSessionSigningKey();
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const revokedTokenIds = new Set<string>();

const MAX_ACTIVITY_LOGS = 500;

const state: PersistedRbacState = {
  users: [],
  assignments: [],
  issueRequests: [],
  activityLogs: [],
  settings: {
    adminTelegramChatId: "",
    botUsername: "",
  },
};

function generateTelegramLinkCode(): string {
  return `TG-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

export function hashPassword(password: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { hash, salt };
}

export function verifyPassword(
  password: string,
  hash: string,
  salt: string
): boolean {
  if (!hash || !salt) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function verifyConstantTimeString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function sanitizeUser(u: PortalUser): SafePortalUser {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    role: u.role,
    telegramChatId: u.telegramChatId,
    telegramLinkCode: u.telegramLinkCode,
    active: u.active,
    createdAt: u.createdAt,
  };
}

let lastStoreMtimeMs = 0;

function pruneOrphanedActiveAssignments(): boolean {
  const validUserIds = new Set(state.users.map((u) => u.id));
  const before = state.assignments.length;
  state.assignments = state.assignments.filter(
    (a) => a.status === "completed" || validUserIds.has(a.userId)
  );
  return state.assignments.length !== before;
}

function loadStoreFromDisk(): void {
  try {
    if (!fs.existsSync(RBAC_STORE_PATH)) return;
    const stat = fs.statSync(RBAC_STORE_PATH);
    const raw = fs.readFileSync(RBAC_STORE_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<PersistedRbacState>;
    if (Array.isArray(parsed.users)) {
      state.users = parsed.users;
    }
    if (Array.isArray(parsed.assignments)) {
      state.assignments = parsed.assignments;
    }
    if (Array.isArray(parsed.issueRequests)) {
      state.issueRequests = parsed.issueRequests;
    }
    if (Array.isArray(parsed.activityLogs)) {
      state.activityLogs = parsed.activityLogs.slice(0, MAX_ACTIVITY_LOGS);
    }
    if (parsed.settings && typeof parsed.settings === "object") {
      state.settings = {
        adminTelegramChatId: String(parsed.settings.adminTelegramChatId || ""),
        botUsername: String(parsed.settings.botUsername || ""),
      };
    }
    lastStoreMtimeMs = stat.mtimeMs;
    if (pruneOrphanedActiveAssignments()) {
      saveStoreToDisk();
    }
  } catch (err: unknown) {
    console.error("[rbacStore] Failed loading RBAC store from disk:", err);
  }
}

export function syncStoreFromDiskIfChanged(): void {
  try {
    if (!fs.existsSync(RBAC_STORE_PATH)) return;
    const stat = fs.statSync(RBAC_STORE_PATH);
    if (stat.mtimeMs > lastStoreMtimeMs) {
      loadStoreFromDisk();
    }
  } catch {
    // non-fatal stat error
  }
}

function saveStoreToDisk(): void {
  try {
    ensureDataDirExists();
    const serialized = JSON.stringify(state, null, 2);
    const tmpPath = `${RBAC_STORE_PATH}.tmp.${process.pid}`;
    try {
      fs.writeFileSync(tmpPath, serialized, "utf8");
      fs.renameSync(tmpPath, RBAC_STORE_PATH);
    } catch {
      fs.writeFileSync(RBAC_STORE_PATH, serialized, "utf8");
    }
    try {
      lastStoreMtimeMs = fs.statSync(RBAC_STORE_PATH).mtimeMs;
    } catch {
      // ignore stat failure
    }
  } catch (err: unknown) {
    console.error("[rbacStore] Failed saving RBAC store to disk:", err);
  }
}

loadStoreFromDisk();

function getNormalizedEnvAdminPasscode(): string {
  let raw = (process.env.ADMIN_PASSCODE || "").trim();
  if (
    raw.length >= 2 &&
    ((raw.startsWith('"') && raw.endsWith('"')) ||
      (raw.startsWith("'") && raw.endsWith("'")))
  ) {
    raw = raw.slice(1, -1).trim();
  }
  const upper = raw.toUpperCase();
  if (
    !raw ||
    upper === "MY_ADMIN_PASSCODE" ||
    upper === "YOUR_ADMIN_PASSCODE" ||
    upper === "CHANGE_ME" ||
    upper === "PLACEHOLDER"
  ) {
    return "";
  }
  return raw;
}

export function hasEnvAdminPasscode(): boolean {
  return Boolean(getNormalizedEnvAdminPasscode());
}

export function getAdminUsers(): PortalUser[] {
  return state.users.filter((u) => u.role === "admin" && u.active);
}

export function needsFirstRunAdminSetup(): boolean {
  return !hasEnvAdminPasscode() && getAdminUsers().length === 0;
}

export function claimFirstRunAdmin(args: {
  username: string;
  displayName: string;
  password: string;
  telegramChatId?: string;
}): SafePortalUser {
  if (!needsFirstRunAdminSetup()) {
    throw new Error(
      "Admin account is already configured. Please sign in normally."
    );
  }
  const cleanUsername = args.username.trim().toLowerCase();
  if (!/^[a-z0-9_.-]{3,32}$/.test(cleanUsername)) {
    throw new Error(
      "Username must be 3-32 characters (letters, numbers, _, ., or -)."
    );
  }
  if (!args.password || args.password.length < 6) {
    throw new Error("Admin password must be at least 6 characters long.");
  }
  const cleanName = args.displayName.trim() || "Portal Admin";
  const { hash, salt } = hashPassword(args.password);
  const cleanChatId =
    args.telegramChatId && /^-?\d+$/.test(args.telegramChatId.trim())
      ? args.telegramChatId.trim()
      : undefined;

  const adminUser: PortalUser = {
    id: `usr_admin_${crypto.randomBytes(4).toString("hex")}`,
    username: cleanUsername,
    displayName: cleanName.slice(0, 64),
    role: "admin",
    passwordHash: hash,
    passwordSalt: salt,
    telegramChatId: cleanChatId,
    telegramLinkCode: generateTelegramLinkCode(),
    active: true,
    createdAt: new Date().toISOString(),
  };

  state.users.push(adminUser);
  if (cleanChatId && !state.settings.adminTelegramChatId) {
    state.settings.adminTelegramChatId = cleanChatId;
  }
  saveStoreToDisk();
  return sanitizeUser(adminUser);
}

export function authenticateUser(
  usernameInput: string,
  passwordInput: string
): SafePortalUser | null {
  const cleanUsername = usernameInput.trim().toLowerCase();
  if (!cleanUsername || !passwordInput) return null;

  const findActiveByUsernameOrDisplayName = (
    target: string
  ): PortalUser | undefined => {
    const exact = state.users.find((u) => u.active && u.username === target);
    if (exact) return exact;
    const byDisplay = state.users.filter(
      (u) => u.active && u.displayName.trim().toLowerCase() === target
    );
    return byDisplay.length === 1 ? byDisplay[0] : undefined;
  };

  // Check process.env.ADMIN_PASSCODE override first for admin login
  const envPasscode = getNormalizedEnvAdminPasscode();
  if (envPasscode) {
    const existingAdmin =
      state.users.find(
        (u) =>
          u.role === "admin" &&
          u.active &&
          (u.username === cleanUsername ||
            u.displayName.trim().toLowerCase() === cleanUsername)
      ) || (cleanUsername === "admin" ? getAdminUsers()[0] : undefined);
    const isDefaultAdminLogin =
      cleanUsername === "admin" ||
      cleanUsername === "portal admin" ||
      Boolean(existingAdmin);
    const matchesEnvPasscode =
      verifyConstantTimeString(passwordInput, envPasscode) ||
      verifyConstantTimeString(passwordInput.trim(), envPasscode);

    if (isDefaultAdminLogin && matchesEnvPasscode) {
      if (existingAdmin) {
        return sanitizeUser(existingAdmin);
      }
      // Provision env-backed admin profile (without storing plaintext secret)
      const { hash, salt } = hashPassword(crypto.randomBytes(24).toString("hex"));
      const envAdmin: PortalUser = {
        id: `usr_admin_env`,
        username: "admin",
        displayName: "Portal Admin",
        role: "admin",
        passwordHash: hash,
        passwordSalt: salt,
        telegramChatId: state.settings.adminTelegramChatId || undefined,
        telegramLinkCode: generateTelegramLinkCode(),
        active: true,
        createdAt: new Date().toISOString(),
      };
      state.users.push(envAdmin);
      saveStoreToDisk();
      return sanitizeUser(envAdmin);
    }
  }

  const found = findActiveByUsernameOrDisplayName(cleanUsername);
  if (!found) return null;

  if (!verifyPassword(passwordInput, found.passwordHash, found.passwordSalt)) {
    return null;
  }

  return sanitizeUser(found);
}

interface SessionTokenPayload {
  uid: string;
  username: string;
  role: UserRole;
  jti: string;
  exp: number;
}

export function issueSessionToken(user: SafePortalUser): string {
  const payload: SessionTokenPayload = {
    uid: user.id,
    username: user.username,
    role: user.role,
    jti: crypto.randomBytes(12).toString("hex"),
    exp: Date.now() + SESSION_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sig = crypto
    .createHmac("sha256", SESSION_SIGNING_KEY)
    .update(payloadB64)
    .digest("base64url");
  return `${payloadB64}.${sig}`;
}

export function verifySessionToken(token: string): SafePortalUser | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [payloadB64, sig] = parts;
    const expectedSig = crypto
      .createHmac("sha256", SESSION_SIGNING_KEY)
      .update(payloadB64)
      .digest("base64url");
    if (!verifyConstantTimeString(sig, expectedSig)) return null;

    const payload = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    ) as SessionTokenPayload;

    if (!payload.uid || !payload.jti || !payload.exp) return null;
    if (Date.now() > payload.exp) return null;
    if (revokedTokenIds.has(payload.jti)) return null;

    const user = state.users.find((u) => u.id === payload.uid && u.active);
    if (!user) return null;
    return sanitizeUser(user);
  } catch {
    return null;
  }
}

export function revokeSessionToken(token: string): void {
  try {
    const [payloadB64] = token.split(".");
    if (!payloadB64) return;
    const payload = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8")
    ) as Partial<SessionTokenPayload>;
    if (payload.jti) {
      revokedTokenIds.add(payload.jti);
    }
  } catch {
    // ignore malformed token on logout
  }
}

// =========================================================================
// USER MANAGEMENT (ADMIN ONLY)
// =========================================================================

export function listAllUsers(): SafePortalUser[] {
  return state.users.map(sanitizeUser);
}

export function getUserById(userId: string): SafePortalUser | null {
  const u = state.users.find((x) => x.id === userId);
  return u ? sanitizeUser(u) : null;
}

export function getUserByTelegramChatId(chatId: string): SafePortalUser | null {
  const clean = String(chatId).trim();
  const u = state.users.find((x) => x.active && x.telegramChatId === clean);
  return u ? sanitizeUser(u) : null;
}

export function linkTelegramByCode(
  code: string,
  chatId: string
): SafePortalUser | null {
  let cleanCode = code.trim().toUpperCase();
  const cleanChatId = String(chatId).trim();
  if (!cleanCode || !/^-?\d+$/.test(cleanChatId)) return null;
  if (/^[A-F0-9]{6}$/.test(cleanCode)) {
    cleanCode = `TG-${cleanCode}`;
  }

  const user = state.users.find(
    (u) => u.active && u.telegramLinkCode.toUpperCase() === cleanCode
  );
  if (!user) return null;

  // Unlink this chatId from any previous user if reused
  for (const other of state.users) {
    if (other.id !== user.id && other.telegramChatId === cleanChatId) {
      other.telegramChatId = undefined;
    }
  }

  user.telegramChatId = cleanChatId;
  if (user.role === "admin" && !state.settings.adminTelegramChatId) {
    state.settings.adminTelegramChatId = cleanChatId;
  }
  saveStoreToDisk();
  return sanitizeUser(user);
}

export function createContributorUser(args: {
  username: string;
  displayName: string;
  password: string;
  telegramChatId?: string;
}): SafePortalUser {
  const cleanUsername = args.username.trim().toLowerCase();
  if (!/^[a-z0-9_.-]{3,32}$/.test(cleanUsername)) {
    throw new Error(
      "Username must be 3-32 characters (letters, numbers, _, ., or -)."
    );
  }
  if (state.users.some((u) => u.username === cleanUsername)) {
    throw new Error(`Username "${cleanUsername}" already exists.`);
  }
  if (!args.password || args.password.length < 6) {
    throw new Error("Password must be at least 6 characters.");
  }

  const cleanChatId = args.telegramChatId?.trim();
  if (cleanChatId && !/^-?\d+$/.test(cleanChatId)) {
    throw new Error("Telegram Chat ID must be numeric (e.g. 582910421).");
  }

  const { hash, salt } = hashPassword(args.password);
  const newUser: PortalUser = {
    id: `usr_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
    username: cleanUsername,
    displayName: (args.displayName || cleanUsername).trim().slice(0, 64),
    role: "contributor",
    passwordHash: hash,
    passwordSalt: salt,
    telegramChatId: cleanChatId || undefined,
    telegramLinkCode: generateTelegramLinkCode(),
    active: true,
    createdAt: new Date().toISOString(),
  };

  state.users.push(newUser);
  saveStoreToDisk();
  return sanitizeUser(newUser);
}

export function updateUserDetails(
  userId: string,
  updates: {
    displayName?: string;
    telegramChatId?: string;
    password?: string;
    active?: boolean;
  }
): SafePortalUser {
  const user = state.users.find((u) => u.id === userId);
  if (!user) throw new Error("User not found.");

  if (typeof updates.displayName === "string" && updates.displayName.trim()) {
    user.displayName = updates.displayName.trim().slice(0, 64);
  }
  if (typeof updates.telegramChatId === "string") {
    const clean = updates.telegramChatId.trim();
    if (clean && !/^-?\d+$/.test(clean)) {
      throw new Error("Telegram Chat ID must be numeric.");
    }
    user.telegramChatId = clean || undefined;
    if (user.role === "admin" && clean) {
      state.settings.adminTelegramChatId = clean;
    }
  }
  if (typeof updates.password === "string" && updates.password.length > 0) {
    if (updates.password.length < 6) {
      throw new Error("New password must be at least 6 characters.");
    }
    const { hash, salt } = hashPassword(updates.password);
    user.passwordHash = hash;
    user.passwordSalt = salt;
  }
  if (typeof updates.active === "boolean" && user.role !== "admin") {
    user.active = updates.active;
  }

  saveStoreToDisk();
  return sanitizeUser(user);
}

export function deleteContributorUser(userId: string): SafePortalUser {
  const idx = state.users.findIndex((u) => u.id === userId);
  if (idx === -1) throw new Error("User not found.");
  if (state.users[idx].role === "admin") {
    throw new Error("Cannot delete Admin account.");
  }
  const removed = sanitizeUser(state.users[idx]);
  state.users.splice(idx, 1);
  // Remove active (unfinished) assignments belonging to the deleted contributor so no ghost tasks remain
  state.assignments = state.assignments.filter(
    (a) => !(a.userId === userId && a.status === "assigned")
  );
  saveStoreToDisk();
  return removed;
}

// =========================================================================
// TOPIC ASSIGNMENTS (AUTO-REMOVED ON COMPLETION)
// =========================================================================

export function listAssignments(filter?: {
  userId?: string;
  status?: "assigned" | "completed";
}): TopicAssignment[] {
  syncStoreFromDiskIfChanged();
  const validUserIds = new Set(state.users.map((u) => u.id));
  return state.assignments.filter((a) => {
    if (a.status === "assigned" && !validUserIds.has(a.userId)) return false;
    if (filter?.userId && a.userId !== filter.userId) return false;
    if (filter?.status && a.status !== filter.status) return false;
    return true;
  });
}

export function getActiveAssignedTopicsForUser(
  userId: string
): TopicAssignment[] {
  return state.assignments.filter(
    (a) => a.userId === userId && a.status === "assigned"
  );
}

export function createTopicAssignment(args: {
  userId: string;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  languageMode: "en" | "en+hi";
  targetSetSize: number;
  assignedBy: string;
}): TopicAssignment {
  const user = state.users.find((u) => u.id === args.userId && u.active);
  if (!user) throw new Error("Target user not found or inactive.");
  const cleanTopic = String(args.topic || "").trim();
  if (!cleanTopic || cleanTopic.length > 160) {
    throw new Error("Invalid chapter/topic name.");
  }

  // Prevent duplicate active assignment of the same topic+difficulty for the same user
  const duplicate = state.assignments.find(
    (a) =>
      a.userId === user.id &&
      a.topic === args.topic &&
      a.difficultyMode === args.difficultyMode &&
      a.status === "assigned"
  );
  if (duplicate) {
    throw new Error(
      `"${args.topic}" (${args.difficultyMode}) is already actively assigned to ${user.displayName}.`
    );
  }

  const assignment: TopicAssignment = {
    id: `asgn_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
    userId: user.id,
    username: user.username,
    displayName: user.displayName,
    topic: args.topic,
    difficultyMode: args.difficultyMode || "Easy",
    languageMode: args.languageMode || "en",
    targetSetSize: Math.max(1, Math.min(200, Math.round(args.targetSetSize || 20))),
    status: "assigned",
    assignedAt: new Date().toISOString(),
    assignedBy: args.assignedBy,
  };

  state.assignments.unshift(assignment);
  saveStoreToDisk();
  return assignment;
}

export function createBulkTopicAssignments(args: {
  userIds: string[];
  topics: ApprovedTopic[];
  difficultyMode: DifficultyMode;
  languageMode: "en" | "en+hi";
  targetSetSize: number;
  assignedBy: string;
}): { created: TopicAssignment[]; skipped: string[] } {
  const uniqueUserIds = Array.from(
    new Set(args.userIds.map((id) => String(id).trim()).filter(Boolean))
  );
  if (uniqueUserIds.length === 0) {
    throw new Error("Select at least one contributor.");
  }

  const validTopics = Array.from(
    new Set(args.topics.map((t) => String(t || "").trim()))
  ).filter((t) => t.length > 0 && t.length <= 160);
  if (validTopics.length === 0) {
    throw new Error("Select at least one valid chapter.");
  }

  const targetSize = Math.max(
    1,
    Math.min(200, Math.round(args.targetSetSize || 20))
  );
  const diffMode: DifficultyMode = args.difficultyMode || "Easy";
  const langMode: "en" | "en+hi" = args.languageMode || "en";

  const created: TopicAssignment[] = [];
  const skipped: string[] = [];

  for (const uid of uniqueUserIds) {
    const user = state.users.find((u) => u.id === uid && u.active);
    if (!user) continue;

    for (const topic of validTopics) {
      const duplicate = state.assignments.find(
        (a) =>
          a.userId === user.id &&
          a.topic === topic &&
          a.difficultyMode === diffMode &&
          a.status === "assigned"
      );
      if (duplicate) {
        skipped.push(`${topic} (${user.displayName})`);
        continue;
      }

      const assignment: TopicAssignment = {
        id: `asgn_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
        userId: user.id,
        username: user.username,
        displayName: user.displayName,
        topic,
        difficultyMode: diffMode,
        languageMode: langMode,
        targetSetSize: targetSize,
        status: "assigned",
        assignedAt: new Date().toISOString(),
        assignedBy: args.assignedBy,
      };
      state.assignments.unshift(assignment);
      created.push(assignment);
    }
  }

  if (created.length === 0) {
    throw new Error(
      "All selected chapters are already actively assigned with the same difficulty."
    );
  }

  saveStoreToDisk();
  return { created, skipped };
}

export function markAssignmentCompleted(args: {
  userId: string;
  assignmentId?: string;
  topic: ApprovedTopic;
  archiveId: string;
  baseName: string;
  questionRange: string;
}): TopicAssignment | null {
  let target: TopicAssignment | undefined;
  if (args.assignmentId) {
    target = state.assignments.find(
      (a) =>
        a.id === args.assignmentId &&
        a.userId === args.userId &&
        a.status === "assigned"
    );
  }
  if (!target) {
    target = state.assignments.find(
      (a) =>
        a.userId === args.userId &&
        a.topic === args.topic &&
        a.status === "assigned"
    );
  }
  if (!target) return null;

  target.status = "completed";
  target.completedAt = new Date().toISOString();
  target.completedArchiveId = args.archiveId;
  target.completedBaseName = args.baseName;
  target.completedQuestionRange = args.questionRange;
  saveStoreToDisk();
  return target;
}

export function removeAssignmentByAdmin(assignmentId: string): TopicAssignment {
  const idx = state.assignments.findIndex((a) => a.id === assignmentId);
  if (idx === -1) throw new Error("Assignment not found.");
  const [removed] = state.assignments.splice(idx, 1);
  saveStoreToDisk();
  return removed;
}

export function removeAssignmentForUser(
  assignmentId: string,
  requester: SafePortalUser
): TopicAssignment {
  const idx = state.assignments.findIndex((a) => a.id === assignmentId);
  if (idx === -1) throw new Error("Chapter assignment not found.");
  const target = state.assignments[idx];
  if (requester.role !== "admin" && target.userId !== requester.id) {
    throw new Error("You can only delete your own chapter assignments.");
  }
  const [removed] = state.assignments.splice(idx, 1);
  saveStoreToDisk();
  return removed;
}

export function reopenAssignmentByAdmin(assignmentId: string): TopicAssignment {
  const found = state.assignments.find((a) => a.id === assignmentId);
  if (!found) throw new Error("Assignment not found.");
  found.status = "assigned";
  found.completedAt = undefined;
  saveStoreToDisk();
  return found;
}

// =========================================================================
// CHAPTER ISSUE REQUESTS ("Request if the chapter has gone wrong")
// =========================================================================

export function listIssueRequests(filter?: {
  userId?: string;
}): ChapterIssueRequest[] {
  if (!filter?.userId) return state.issueRequests;
  return state.issueRequests.filter((r) => r.userId === filter.userId);
}

export function createIssueRequest(args: {
  user: SafePortalUser;
  assignmentId?: string;
  topic: ApprovedTopic;
  issueType: IssueType;
  requestedTopic?: ApprovedTopic;
  reason: string;
}): ChapterIssueRequest {
  const cleanReason = args.reason.trim();
  if (!cleanReason || cleanReason.length < 4) {
    throw new Error("Please describe what went wrong with this chapter.");
  }
  const cleanTopic = String(args.topic || "").trim();
  if (!cleanTopic || cleanTopic.length > 160) {
    throw new Error("Invalid chapter/topic selected.");
  }
  const cleanRequestedTopic = args.requestedTopic
    ? String(args.requestedTopic).trim()
    : "";

  const reqEntry: ChapterIssueRequest = {
    id: `req_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
    userId: args.user.id,
    username: args.user.username,
    displayName: args.user.displayName,
    assignmentId: args.assignmentId,
    topic: cleanTopic,
    issueType: args.issueType || "wrong_chapter",
    requestedTopic:
      cleanRequestedTopic.length > 0 && cleanRequestedTopic.length <= 160
        ? cleanRequestedTopic
        : undefined,
    reason: cleanReason.slice(0, 600),
    status: "pending",
    createdAt: new Date().toISOString(),
  };

  state.issueRequests.unshift(reqEntry);
  saveStoreToDisk();
  return reqEntry;
}

export function resolveIssueRequest(args: {
  requestId: string;
  action: "reopen" | "reassign" | "resolve";
  newTopic?: ApprovedTopic;
  adminNote?: string;
  adminUsername: string;
  defaultTargetSetSize: number;
}): { request: ChapterIssueRequest; updatedAssignment?: TopicAssignment } {
  const reqEntry = state.issueRequests.find((r) => r.id === args.requestId);
  if (!reqEntry) throw new Error("Chapter issue request not found.");

  let updatedAssignment: TopicAssignment | undefined;

  if (args.action === "reopen") {
    // Reopen existing assignment or create a fresh active assignment for the topic
    const existing =
      (reqEntry.assignmentId &&
        state.assignments.find((a) => a.id === reqEntry.assignmentId)) ||
      state.assignments.find(
        (a) => a.userId === reqEntry.userId && a.topic === reqEntry.topic
      );

    if (existing) {
      existing.status = "assigned";
      existing.completedAt = undefined;
      updatedAssignment = existing;
    } else {
      updatedAssignment = createTopicAssignment({
        userId: reqEntry.userId,
        topic: reqEntry.topic,
        difficultyMode: "Easy",
        languageMode: "en",
        targetSetSize: args.defaultTargetSetSize,
        assignedBy: args.adminUsername,
      });
    }
    reqEntry.status = "approved_reopened";
  } else if (args.action === "reassign") {
    const targetTopic = String(args.newTopic || reqEntry.requestedTopic || "").trim();
    if (!targetTopic || targetTopic.length > 160) {
      throw new Error("Please select a valid replacement topic to reassign.");
    }
    // Remove or update the erroneous active assignment if present
    if (reqEntry.assignmentId) {
      const existing = state.assignments.find(
        (a) => a.id === reqEntry.assignmentId
      );
      if (existing) {
        existing.topic = targetTopic;
        existing.status = "assigned";
        existing.completedAt = undefined;
        updatedAssignment = existing;
      }
    }
    if (!updatedAssignment) {
      updatedAssignment = createTopicAssignment({
        userId: reqEntry.userId,
        topic: targetTopic,
        difficultyMode: "Easy",
        languageMode: "en",
        targetSetSize: args.defaultTargetSetSize,
        assignedBy: args.adminUsername,
      });
    }
    reqEntry.status = "approved_reassigned";
  } else {
    reqEntry.status = "resolved";
  }

  reqEntry.resolvedAt = new Date().toISOString();
  reqEntry.adminNote = (args.adminNote || "").trim().slice(0, 400) || undefined;
  saveStoreToDisk();

  return { request: reqEntry, updatedAssignment };
}

// =========================================================================
// PORTAL SETTINGS (ADMIN TELEGRAM FORWARDING & BOT USERNAME)
// =========================================================================

export function getPortalSettings(): PortalSettings {
  return { ...state.settings };
}

export function updatePortalSettings(updates: Partial<PortalSettings>): PortalSettings {
  if (typeof updates.adminTelegramChatId === "string") {
    const clean = updates.adminTelegramChatId.trim();
    if (clean && !/^-?\d+$/.test(clean)) {
      throw new Error("Admin Telegram Chat ID must be numeric.");
    }
    state.settings.adminTelegramChatId = clean;
  }
  if (typeof updates.botUsername === "string") {
    state.settings.botUsername = updates.botUsername
      .trim()
      .replace(/^@/, "")
      .replace(/[^a-zA-Z0-9_]/g, "")
      .slice(0, 64);
  }
  saveStoreToDisk();
  return { ...state.settings };
}

// =========================================================================
// LIVE ACTIVITY LOG (PERSISTED AUDIT TRAIL FOR ADMIN PANEL)
// =========================================================================

export function recordActivityLog(args: {
  user: Pick<SafePortalUser, "id" | "username" | "displayName" | "role">;
  action: ActivityLogAction;
  summary: string;
  chapter?: string;
  details?: string;
}): ActivityLogEntry {
  const entry: ActivityLogEntry = {
    id: `act_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
    timestamp: new Date().toISOString(),
    userId: args.user.id,
    username: args.user.username,
    displayName: args.user.displayName,
    role: args.user.role,
    action: args.action,
    summary: String(args.summary || "").trim().slice(0, 260),
    chapter: args.chapter ? String(args.chapter).trim().slice(0, 120) : undefined,
    details: args.details ? String(args.details).trim().slice(0, 400) : undefined,
  };

  state.activityLogs.unshift(entry);
  if (state.activityLogs.length > MAX_ACTIVITY_LOGS) {
    state.activityLogs.length = MAX_ACTIVITY_LOGS;
  }
  saveStoreToDisk();
  return entry;
}

export function listActivityLogs(limit = 300): ActivityLogEntry[] {
  return state.activityLogs.slice(0, Math.max(1, Math.min(MAX_ACTIVITY_LOGS, limit)));
}

export function clearActivityLogs(): void {
  state.activityLogs = [];
  saveStoreToDisk();
}

