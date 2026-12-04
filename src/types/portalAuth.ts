import { ApprovedTopic, DifficultyMode } from "../data/physicsPresets";

export type UserRole = "admin" | "contributor";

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

export interface PortalSettingsInfo {
  botUsername: string;
  adminTelegramConfigured: boolean;
  adminTelegramChatId?: string;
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

