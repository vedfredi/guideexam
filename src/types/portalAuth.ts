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
