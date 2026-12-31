// Drizzle schema for the AI 公司 space.
//
// tasks: work the owner issues to Coordinator. subtasks: the dispatch plan —
// one row per trade assignment （调度 / 调研 / 写作 / 开发 / 运营 /
// 质检； the column keeps its original name). activity_log: the
// delivery / progress / alert timeline shown to the owner.
//
// Blocked handling lives on the task row so nothing stalls silently:
// blocked_reason / blocked_since / decision_needed say where it is
// stuck, since when, and what the owner must decide; retry_count /
// next_retry_at drive backoff auto-retries for retryable failures;
// last_progress_at + escalation_level drive stall detection and
// transition-only escalation alerts; last_blocked_* keeps the most
// recent blockage and its resolution visible after recovery.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const tasks = sqliteTable("tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  title: text("title").notNull(),
  brief: text("brief").notNull().default(""),
  priority: text("priority", { enum: ["high", "normal", "low"] })
    .notNull()
    .default("normal"),
  status: text("status", {
    enum: ["waiting", "in_progress", "blocked", "review", "delivered", "failed", "cancelled"],
  })
    .notNull()
    .default("waiting"),
  dueDate: text("due_date"),
  dispatchSummary: text("dispatch_summary"),
  deliverySummary: text("delivery_summary"),
  deliverables: text("deliverables"),
  retrospective: text("retrospective"),
  agentTaskId: text("agent_task_id"),
  blockedReason: text("blocked_reason"),
  blockedSince: integer("blocked_since", { mode: "timestamp_ms" }),
  decisionNeeded: text("decision_needed"),
  retryCount: integer("retry_count").notNull().default(0),
  nextRetryAt: integer("next_retry_at", { mode: "timestamp_ms" }),
  lastProgressAt: integer("last_progress_at", { mode: "timestamp_ms" }),
  escalationLevel: integer("escalation_level").notNull().default(0),
  lastBlockedReason: text("last_blocked_reason"),
  lastBlockedSeconds: integer("last_blocked_seconds"),
  lastResolution: text("last_resolution"),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const subtasks = sqliteTable("subtasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: integer("task_id").notNull(),
  department: text("department", {
    enum: ["coordinator", "research", "content", "dev", "ops", "qa"],
  }).notNull(),
  title: text("title").notNull(),
  instruction: text("instruction").notNull().default(""),
  status: text("status", { enum: ["pending", "in_progress", "done", "blocked"] })
    .notNull()
    .default("pending"),
  result: text("result"),
  blockedReason: text("blocked_reason"),
  blockedSince: integer("blocked_since", { mode: "timestamp_ms" }),
  sort: integer("sort").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const activityLog = sqliteTable("activity_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  taskId: integer("task_id"),
  department: text("department", {
    enum: ["coordinator", "research", "content", "dev", "ops", "qa"],
  }),
  kind: text("kind", {
    enum: ["dispatch", "progress", "delivery", "note", "system", "alert", "recovery"],
  })
    .notNull()
    .default("note"),
  message: text("message").notNull(),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
