import { ApprovedTopic, DifficultyMode } from "../data/physicsPresets";

export type UserRole = "admin" | "contributor";

export type PayoutCurrency = "INR" | "USD";

export interface SafePortalUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  telegramChatId?: string;
  telegramLinkCode: string;
  active: boolean;
  ratePerQuestion?: number;
  ratePerChapter?: number;
  currency?: PayoutCurrency;
  createdAt: string;
}

export interface CatalogChapter {
  id: string;
  course: string;
  subject: string;
  chapter: string;
  code?: string;
  defaultHardSetSize?: number;
  builtIn?: boolean;
  createdBy?: string;
  createdAt?: string;
}

export type WorkReviewStatus = "pending_review" | "approved" | "rejected";
export type PayoutStatus = "unpaid" | "paid";

export interface TopicAssignment {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  course?: string;
  subject?: string;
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
  submittedQuestionCount?: number;
  reviewStatus?: WorkReviewStatus;
  reviewComment?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  rejectionCount?: number;
  payoutStatus?: PayoutStatus;
  paidAt?: string;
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
  | "rules_updated"
  | "catalog_updated"
  | "work_approved"
  | "work_rejected"
  | "payout_updated";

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

export interface GeneratedArchiveSummary {
  id: string;
  baseName: string;
  xlsxFilename: string;
  zipFilename: string;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  startId: string;
  endId: string;
  uniqueQuestionCount: number;
  svgCount: number;
  createdAt: string;
  source: "telegram" | "studio";
  chatId?: string;
  senderName?: string;
  createdByUserId?: string;
  createdByUsername?: string;
  createdByName?: string;
  sharedWithAdmin?: boolean;
  sharedAt?: string;
}

export interface WorkspaceDraftSummary {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  assignmentId?: string;
  topic: ApprovedTopic;
  difficultyMode: DifficultyMode;
  startId: string;
  endId: string;
  uniqueQuestionCount: number;
  targetSetSize: number;
  svgCount: number;
  updatedAt: string;
}
