// Actions for the AI 公司 space.
//
// The owner issues a task; Coordinator (inference) breaks it into trade
// subtasks （调度 / 调研 / 写作 / 开发 / 运营 / 质检）, then a
// background agent task executes the work with full tools and writes
// progress + the final delivery back through updateSubtask /
// reportTaskResult.
//
// Blocked work never stalls silently: entering blocked/failed records
// the reason, the start time and the decision the owner must make, and
// logs one alert (state transitions only, no same-state spam).
// Retryable failures get backoff auto-retries; checkStalledTasks
// (called by the client and on a schedule) fires due retries and
// escalates long-blocked / no-progress / long-review tasks level by
// level, reporting each escalation to the owner. Recovery is logged
// with the waited duration and how it was resolved.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const departmentSchema = z.enum(["coordinator", "research", "content", "dev", "ops", "qa"]);
type Department = z.infer<typeof departmentSchema>;

/** People are labelled by trade only. */
const TRADE_NAMES: Record<Department, string> = {
  coordinator: "调度",
  research: "调研",
  content: "写作",
  dev: "开发",
  ops: "运营",
  qa: "质检",
};

const taskSchema = z.object({
  id: z.number(),
  title: z.string(),
  brief: z.string(),
  priority: z.enum(["high", "normal", "low"]),
  status: z.enum(["waiting", "in_progress", "blocked", "review", "delivered", "failed", "cancelled"]),
  dueDate: z.string().nullable(),
  dispatchSummary: z.string().nullable(),
  deliverySummary: z.string().nullable(),
  deliverables: z.string().nullable(),
  retrospective: z.string().nullable(),
  blockedReason: z.string().nullable(),
  blockedSince: z.string().nullable(),
  decisionNeeded: z.string().nullable(),
  retryCount: z.number(),
  nextRetryAt: z.string().nullable(),
  lastProgressAt: z.string().nullable(),
  escalationLevel: z.number(),
  lastBlockedReason: z.string().nullable(),
  lastBlockedSeconds: z.number().nullable(),
  lastResolution: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const subtaskSchema = z.object({
  id: z.number(),
  taskId: z.number(),
  department: departmentSchema,
  title: z.string(),
  instruction: z.string(),
  status: z.enum(["pending", "in_progress", "done", "blocked"]),
  result: z.string().nullable(),
  blockedReason: z.string().nullable(),
  blockedSince: z.string().nullable(),
  sort: z.number(),
  updatedAt: z.string(),
});

const logSchema = z.object({
  id: z.number(),
  taskId: z.number().nullable(),
  department: departmentSchema.nullable(),
  kind: z.enum(["dispatch", "progress", "delivery", "note", "system", "alert", "recovery"]),
  message: z.string(),
  createdAt: z.string(),
});

type TaskRow = typeof schema.tasks.$inferSelect;
type SubtaskRow = typeof schema.subtasks.$inferSelect;
type LogKind = z.infer<typeof logSchema>["kind"];

const MAX_AUTO_RETRIES = 3;
const RETRY_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000];
const HOUR = 60 * 60_000;
/** Escalation thresholds per state; only level increases are reported. */
const ESCALATION_THRESHOLDS: Record<string, number[]> = {
  blocked: [1 * HOUR, 4 * HOUR, 12 * HOUR],
  failed: [1 * HOUR, 4 * HOUR, 12 * HOUR],
  in_progress: [45 * 60_000, 2 * HOUR, 6 * HOUR],
  review: [4 * HOUR, 24 * HOUR, 72 * HOUR],
};

function toTask(row: TaskRow): z.infer<typeof taskSchema> {
  return {
    id: row.id,
    title: row.title,
    brief: row.brief,
    priority: row.priority,
    status: row.status,
    dueDate: row.dueDate,
    dispatchSummary: row.dispatchSummary,
    deliverySummary: row.deliverySummary,
    deliverables: row.deliverables,
    retrospective: row.retrospective,
    blockedReason: row.blockedReason,
    blockedSince: row.blockedSince?.toISOString() ?? null,
    decisionNeeded: row.decisionNeeded,
    retryCount: row.retryCount,
    nextRetryAt: row.nextRetryAt?.toISOString() ?? null,
    lastProgressAt: row.lastProgressAt?.toISOString() ?? null,
    escalationLevel: row.escalationLevel,
    lastBlockedReason: row.lastBlockedReason,
    lastBlockedSeconds: row.lastBlockedSeconds,
    lastResolution: row.lastResolution,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toSubtask(row: SubtaskRow): z.infer<typeof subtaskSchema> {
  return {
    id: row.id,
    taskId: row.taskId,
    department: row.department,
    title: row.title,
    instruction: row.instruction,
    status: row.status,
    result: row.result,
    blockedReason: row.blockedReason,
    blockedSince: row.blockedSince?.toISOString() ?? null,
    sort: row.sort,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Generated text uses trade wording even if a model slips. */
function tradeWording(text: string): string {
  return text
    .replaceAll("研究部", "调研")
    .replaceAll("内容部", "写作")
    .replaceAll("开发部", "开发")
    .replaceAll("运营部", "运营")
    .replaceAll("质检部", "质检")
    .replaceAll("各部门", "各工种")
    .replaceAll("部门", "工种");
}

function formatDuration(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} 秒`;
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} 分钟`;
  if (seconds < 48 * 3600) {
    const hours = seconds / 3600;
    return `${hours >= 10 ? Math.round(hours) : hours.toFixed(1)} 小时`;
  }
  return `${(seconds / 86400).toFixed(1)} 天`;
}

const DEFAULT_DECISION = "需要负责人决定：批准继续、重新调度、退回重做，或取消任务。";

async function log(
  ctx: Ctx,
  entry: {
    taskId: number | null;
    department?: Department | null;
    kind: LogKind;
    message: string;
  },
) {
  await ctx.db<typeof schema>().insert(schema.activityLog).values({
    taskId: entry.taskId,
    department: entry.department ?? null,
    kind: entry.kind,
    message: entry.message,
  });
}

async function loadTask(ctx: Ctx, taskId: number): Promise<TaskRow> {
  const [row] = await ctx
    .db<typeof schema>()
    .select()
    .from(schema.tasks)
    .where(eq(schema.tasks.id, taskId))
    .limit(1);
  if (!row) throw new Error("任务不存在，可能已被删除。");
  return row;
}

async function loadSubtasks(ctx: Ctx, taskId: number): Promise<SubtaskRow[]> {
  return ctx
    .db<typeof schema>()
    .select()
    .from(schema.subtasks)
    .where(eq(schema.subtasks.taskId, taskId))
    .orderBy(asc(schema.subtasks.sort), asc(schema.subtasks.id));
}

function isBlockedState(task: TaskRow): boolean {
  return task.status === "blocked" || task.status === "failed";
}

/**
 * Enter (or stay in) the blocked state. Only the transition into
 * blocked/failed logs an alert; staying blocked just refreshes the
 * reason/decision/retry schedule so the board never spams.
 */
async function markBlocked(
  ctx: Ctx,
  task: TaskRow,
  opts: {
    reason: string;
    decisionNeeded?: string;
    status?: "blocked" | "failed";
    nextRetryAt?: Date | null;
    department?: Department;
    /** Preserve the original wait start for legacy conversions. */
    since?: Date;
  },
): Promise<TaskRow> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const transition = !isBlockedState(task);
  const reason = tradeWording(opts.reason);
  const decision = tradeWording(opts.decisionNeeded ?? DEFAULT_DECISION);
  await db
    .update(schema.tasks)
    .set({
      status: opts.status ?? "blocked",
      blockedReason: reason,
      blockedSince: transition ? (opts.since ?? now) : (task.blockedSince ?? opts.since ?? now),
      decisionNeeded: decision,
      nextRetryAt: opts.nextRetryAt ?? null,
      escalationLevel: transition ? 0 : task.escalationLevel,
      lastProgressAt: now,
      updatedAt: now,
    })
    .where(eq(schema.tasks.id, task.id));
  if (transition) {
    const retryNote = opts.nextRetryAt
      ? `已安排自动重试（第 ${task.retryCount + 1} 次，约 ${formatDuration((opts.nextRetryAt.getTime() - now.getTime()) / 1000)}后），暂无需负责人处理；重试耗尽会再上报。`
      : decision;
    await log(ctx, {
      taskId: task.id,
      department: opts.department ?? "coordinator",
      kind: "alert",
      message: `⚠ 任务「${task.title}」受阻：${reason} ${retryNote}`,
    });
  }
  return loadTask(ctx, task.id);
}

/**
 * Leave the blocked/escalated state, keeping the reason, waited
 * duration and resolution on the row and in the log.
 */
async function clearBlocked(
  ctx: Ctx,
  task: TaskRow,
  resolution: string,
  nextStatus?: TaskRow["status"],
): Promise<void> {
  const db = ctx.db<typeof schema>();
  const now = new Date();
  const wasBlocked = isBlockedState(task) || task.blockedSince !== null || task.escalationLevel > 0;
  const waitedSeconds = task.blockedSince
    ? Math.max(0, Math.round((now.getTime() - task.blockedSince.getTime()) / 1000))
    : null;
  await db
    .update(schema.tasks)
    .set({
      ...(nextStatus ? { status: nextStatus } : {}),
      blockedReason: null,
      blockedSince: null,
      decisionNeeded: null,
      nextRetryAt: null,
      escalationLevel: 0,
      ...(wasBlocked
        ? {
            lastBlockedReason: task.blockedReason ?? task.deliverySummary,
            lastBlockedSeconds: waitedSeconds,
            lastResolution: resolution,
          }
        : {}),
      lastProgressAt: now,
      updatedAt: now,
    })
    .where(eq(schema.tasks.id, task.id));
  if (wasBlocked) {
    await log(ctx, {
      taskId: task.id,
      department: "coordinator",
      kind: "recovery",
      message: `✓ 任务「${task.title}」已解阻${waitedSeconds !== null ? `（受阻 ${formatDuration(waitedSeconds)}）` : ""}：${resolution}。${task.blockedReason ? `原卡点：${task.blockedReason}` : ""}`,
    });
  }
}

// The assignment message handed to the executing agent (Coordinator).
function assignmentMessage(task: TaskRow, subtasks: SubtaskRow[], feedback?: string): string {
  const lines = subtasks
    .map(
      (s) =>
        `- 子任务 #${s.id}【${TRADE_NAMES[s.department]}】${s.title}\n  指令：${s.instruction || "（无补充指令）"}\n  当前状态：${s.status}${s.result ? `\n  已有结果：${s.result}` : ""}${s.blockedReason ? `\n  此前受阻原因：${s.blockedReason}` : ""}`,
    )
    .join("\n");
  return [
    `你是调度员，AI 公司的总经理。负责人通过「AI 公司」空间（slug: ai-company）下发了任务 #${task.id}，由你调度各工种执行并交付。员工只按工种称呼：调度、调研、写作、开发、运营、质检，不要写部门。`,
    ``,
    `任务标题：${task.title}`,
    task.brief ? `详细说明：${task.brief}` : ``,
    `优先级：${task.priority === "high" ? "高" : task.priority === "low" ? "低" : "中"}`,
    task.dueDate ? `期望完成日期：${task.dueDate}` : ``,
    feedback ? `补充意见：${feedback}` : ``,
    ``,
    `调度单（按顺序推进，你一人分饰各工种，但每个子任务按该工种的专业标准产出）：`,
    lines,
    ``,
    `执行要求：`,
    `1. 真正把事情做完：该查资料就查、该做文档/空间/提醒就做，产出负责人能直接用的交付物，不要只写计划。`,
    `2. 开始每个子任务时，调用本空间的 updateSubtask 动作把该子任务标为 in_progress；完成时标为 done 并在 result 里写清产出（结论、链接、文件或空间名称）。耗时较长的子任务中途也要用 updateSubtask 回写一次进展，避免被判定为长时间无进展。`,
    `3. 质检子任务（如有）要真实核对事实、数字和链接，发现问题先修正再交付。`,
    `4. 全部完成后，调用本空间的 reportTaskResult 动作回写：taskId=${task.id}，outcome="delivered"，deliverySummary 写交付摘要，deliverables 写交付物清单（链接/文件路径/空间名，一行一个），retrospective 写一条可复用的方法沉淀（没有就写本次的经验教训）。`,
    `5. 一旦卡住不要静默停滞：某个子任务卡住时立刻用 updateSubtask 把它标为 blocked 并在 result 写清卡点；整件任务需要负责人拍板时调用 reportTaskResult，outcome="blocked"，deliverySummary 写清卡点，decisionNeeded 写清需要负责人决定的具体问题和选项。临时性失败（网络、工具超时、限流等可重试的）用 outcome="failed" 且 retryable=true，系统会自动退避重试；不可重试的失败 retryable=false 并在 decisionNeeded 写清需要负责人怎么决定。不要硬编结果。`,
    `6. 回写完成后，立刻在主对话里向负责人简要汇报：做了什么、交付物在哪、有什么需要他验收或决定；受阻/失败时第一时间上报卡点和需要他拍板的问题，不要等负责人来问。`,
  ]
    .filter((line) => line !== ``)
    .join("\n");
}

async function spawnExecution(
  ctx: Ctx,
  task: TaskRow,
  subtasks: SubtaskRow[],
  feedback?: string,
  opts?: { resolution?: string },
): Promise<{ spawned: boolean; error: string | null }> {
  const db = ctx.db<typeof schema>();
  const fail = async (message: string) => {
    const exhausted = task.retryCount >= MAX_AUTO_RETRIES;
    const nextRetryAt = exhausted
      ? null
      : new Date(Date.now() + (RETRY_BACKOFF_MS[task.retryCount] ?? RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1] ?? 60_000));
    const wasBlocked = isBlockedState(task);
    await markBlocked(ctx, task, {
      reason: `调度未能启动：${message}`,
      decisionNeeded: exhausted
        ? `自动重试已耗尽（共 ${task.retryCount} 次）。${DEFAULT_DECISION}`
        : "暂无需负责人决定，系统会自动重试；重试耗尽会再上报。",
      nextRetryAt,
    });
    if (wasBlocked) {
      // A failed retry attempt is an event worth one line, capped by
      // MAX_AUTO_RETRIES, so this cannot spam.
      await log(ctx, {
        taskId: task.id,
        department: "coordinator",
        kind: "alert",
        message: exhausted
          ? `⚠ 任务「${task.title}」自动重试已耗尽（共 ${task.retryCount} 次），最后一次失败：${message} ${DEFAULT_DECISION}`
          : task.retryCount === 0
            ? `⚠ 任务「${task.title}」解阻后未能启动（${message}），已安排自动重试（第 1 次，约 ${formatDuration((RETRY_BACKOFF_MS[0] ?? 60_000) / 1000)}后），暂无需负责人处理。`
            : `任务「${task.title}」第 ${task.retryCount} 次自动重试未能启动（${message}），已退避到约 ${formatDuration((RETRY_BACKOFF_MS[task.retryCount] ?? 60_000) / 1000)}后再试。`,
      });
    }
    return { spawned: false, error: message };
  };
  try {
    const result = await ctx.agent.spawnTask(assignmentMessage(task, subtasks, feedback), {
      expectsAction: "reportTaskResult",
      dedupeKey: `ai-company-task-${task.id}-${Date.now()}`,
    });
    if (!result.ok) return fail(result.error);
    const now = new Date();
    await db
      .update(schema.tasks)
      .set({ status: "in_progress", agentTaskId: result.taskId, lastProgressAt: now, updatedAt: now })
      .where(eq(schema.tasks.id, task.id));
    const fresh = await loadTask(ctx, task.id);
    if (isBlockedState(task) || task.blockedSince !== null || task.escalationLevel > 0) {
      await clearBlocked(ctx, { ...fresh, blockedReason: task.blockedReason, blockedSince: task.blockedSince, escalationLevel: task.escalationLevel, status: task.status }, opts?.resolution ?? "调度员已重新接单执行", "in_progress");
    } else {
      await log(ctx, {
        taskId: task.id,
        department: "coordinator",
        kind: "dispatch",
        message: feedback
          ? "调度员已收到补充意见，重新调度各工种执行。"
          : "调度员已接单并开始调度各工种执行。",
      });
    }
    return { spawned: true, error: null };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

/** Reset subtasks for a restart: blocked/in-progress go back to pending. */
async function resetSubtasks(
  ctx: Ctx,
  taskId: number,
  mode: "keepDone" | "all",
): Promise<SubtaskRow[]> {
  const db = ctx.db<typeof schema>();
  const subtasks = await loadSubtasks(ctx, taskId);
  for (const subtask of subtasks) {
    if (mode === "keepDone" && subtask.status === "done") continue;
    if (subtask.status === "pending" && !subtask.blockedReason) continue;
    await db
      .update(schema.subtasks)
      .set({
        status: "pending",
        blockedReason: null,
        blockedSince: null,
        ...(mode === "all" ? { result: null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(schema.subtasks.id, subtask.id));
  }
  return loadSubtasks(ctx, taskId);
}

type EscalationNotice = {
  task: TaskRow;
  level: number;
  reason: string;
  decision: string;
  waitedSeconds: number;
};

/**
 * Raise a task's escalation level if it has waited past the next
 * threshold. Only level increases log + report; same level is silent.
 */
async function escalateIfDue(
  ctx: Ctx,
  task: TaskRow,
  now: Date,
): Promise<EscalationNotice | null> {
  const thresholds = ESCALATION_THRESHOLDS[task.status];
  if (!thresholds) return null;
  if ((task.status === "blocked" || task.status === "failed") && task.nextRetryAt) {
    return null; // auto-retry is handling it; do not nag the owner
  }
  const since =
    task.status === "in_progress"
      ? (task.lastProgressAt ?? task.updatedAt)
      : task.status === "review"
        ? (task.lastProgressAt ?? task.updatedAt)
        : (task.blockedSince ?? task.updatedAt);
  const waitedMs = now.getTime() - since.getTime();
  let level = 0;
  thresholds.forEach((threshold, index) => {
    if (waitedMs >= threshold) level = index + 1;
  });
  if (level <= task.escalationLevel) return null;

  const waitedSeconds = Math.round(waitedMs / 1000);
  const reason =
    task.status === "review"
      ? `交付后已等待验收 ${formatDuration(waitedSeconds)}`
      : task.status === "in_progress"
        ? `执行已 ${formatDuration(waitedSeconds)} 无进展回写`
        : `受阻已等待 ${formatDuration(waitedSeconds)}${task.blockedReason ? `，卡点：${task.blockedReason}` : ""}`;
  const decision =
    task.status === "review"
      ? "需要负责人决定：验收通过，或退回重做并说明改哪里。"
      : task.status === "in_progress"
        ? "需要负责人决定：批准继续等待、重新调度（适合确认原执行已停时）、退回重做，或取消任务。"
        : (task.decisionNeeded ?? DEFAULT_DECISION);

  await ctx
    .db<typeof schema>()
    .update(schema.tasks)
    .set({
      escalationLevel: level,
      blockedReason: task.status === "in_progress" || task.status === "review" ? reason : task.blockedReason,
      blockedSince: task.blockedSince ?? since,
      decisionNeeded: decision,
      updatedAt: now,
    })
    .where(eq(schema.tasks.id, task.id));
  await log(ctx, {
    taskId: task.id,
    department: "coordinator",
    kind: "alert",
    message: `⚠ 升级提醒（第 ${level} 级）：任务「${task.title}」${reason}。${decision}`,
  });
  return { task, level, reason, decision, waitedSeconds };
}

/**
 * Report serious escalations (level 2+) to the owner in the main
 * conversation. Level 1 is already loud in the studio + log; chatting
 * for every level-1 would spam.
 */
async function reportEscalations(ctx: Ctx, allNotices: EscalationNotice[]): Promise<void> {
  const notices = allNotices.filter((n) => n.level >= 2);
  if (notices.length === 0) return;
  const lines = notices
    .map(
      (n) =>
        `- 任务 #${n.task.id}「${n.task.title}」（升级第 ${n.level} 级，已等待 ${formatDuration(n.waitedSeconds)}）：${n.reason}。${n.decision}`,
    )
    .join("\n");
  try {
    const result = await ctx.agent.spawnTask(
      [
        `你是调度员。AI 公司空间里有任务长时间受阻/无进展/待验收，刚触发升级提醒，请立刻在主对话向负责人上报，不要等负责人来问：`,
        lines,
        `汇报要求：逐件说清卡在哪、等了多久、需要负责人做什么决定，并给出你的建议选项（批准继续 / 重新调度 / 退回重做 / 取消，或验收通过 / 退回）。不要自行取消或重做；负责人决定后，通过本空间（slug: ai-company）的 resolveBlocked / acceptTask 等动作执行，并把结果回写。`,
      ].join("\n"),
      { dedupeKey: `ai-company-escalation-${notices.map((n) => `${n.task.id}-${n.level}`).join("-")}-${Date.now()}` },
    );
    if (!result.ok) throw new Error(result.error);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await log(ctx, {
      taskId: notices[0]?.task.id ?? null,
      department: "coordinator",
      kind: "system",
      message: `升级提醒未能发到主对话（${message}），已记录在交付记录并在工作室显眼标出，请负责人打开空间处理。`,
    });
  }
}

const dispatchPlanSchema = z.object({
  summary: z.string().describe("一句话说明调度思路"),
  subtasks: z
    .array(
      z.object({
        department: z.enum(["research", "content", "dev", "ops", "qa"]),
        title: z.string().describe("子任务标题，简短具体"),
        instruction: z.string().describe("给该工种的明确指令：做什么、产出什么、注意什么"),
      }),
    )
    .min(1)
    .max(6),
});

export const Actions = {
  getBoard: defineAction({
    description: "读取 AI 公司指挥台：全部任务（含受阻原因、等待时长、重试与升级状态）、子任务分派和交付记录。",
    request: z.object({}),
    response: z.object({
      tasks: z.array(taskSchema),
      subtasks: z.array(subtaskSchema),
      log: z.array(logSchema),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const [taskRows, subtaskRows, logRows] = await Promise.all([
        db.select().from(schema.tasks).orderBy(desc(schema.tasks.id)).limit(100),
        db
          .select()
          .from(schema.subtasks)
          .orderBy(asc(schema.subtasks.sort), asc(schema.subtasks.id)),
        db.select().from(schema.activityLog).orderBy(desc(schema.activityLog.id)).limit(120),
      ]);
      return {
        tasks: taskRows.map(toTask),
        subtasks: subtaskRows.map(toSubtask),
        log: logRows.map((row) => ({
          id: row.id,
          taskId: row.taskId,
          department: row.department,
          kind: row.kind,
          message: row.message,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },
  }),

  dispatchTask: defineAction({
    description:
      "负责人下发新任务：调度员拆解为工种子任务并启动执行；可点名某个工种听令（preferredDepartment），主要工作优先派给该工种。返回任务 id、调度思路和是否成功启动；启动失败会自动退避重试并上报受阻。",
    request: z.object({
      title: z.string().trim().min(1, "先写一句任务标题").max(120),
      brief: z.string().trim().max(4000).default(""),
      priority: z.enum(["high", "normal", "low"]).default("normal"),
      /** 负责人点人听令时预选的工种；null = 调度员总派单。 */
      preferredDepartment: z
        .enum(["research", "content", "dev", "ops", "qa"])
        .nullable()
        .default(null),
      dueDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .nullable()
        .default(null),
    }),
    response: z.object({
      taskId: z.number(),
      dispatchSummary: z.string(),
      spawned: z.boolean(),
      spawnError: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const [task] = await db
        .insert(schema.tasks)
        .values({
          title: args.title,
          brief: args.brief,
          priority: args.priority,
          dueDate: args.dueDate,
          status: "waiting",
          lastProgressAt: now,
        })
        .returning();
      if (!task) throw new Error("任务创建失败，请重试。");

      // Coordinator plans the dispatch. On failure the task is kept with a
      // single subtask for the named trade (or Coordinator) — never lost.
      const preferred = args.preferredDepartment;
      let summary = preferred
        ? `调度员点名${TRADE_NAMES[preferred]}接单执行。`
        : "调度员直接接单执行。";
      let plan: { department: Department; title: string; instruction: string }[] = [
        {
          department: preferred ?? "coordinator",
          title: args.title,
          instruction: args.brief || args.title,
        },
      ];
      try {
        const result = await ctx.inference.complete(
          [
            `负责人下发任务：「${args.title}」`,
            args.brief ? `详细说明：${args.brief}` : ``,
            `优先级：${args.priority === "high" ? "高" : args.priority === "low" ? "低" : "中"}${args.dueDate ? `，期望完成日期：${args.dueDate}` : ``}`,
            ``,
            `请拆解为子任务，分派给工种：research（调研：查资料、调研、比方案，产出带来源的结论）、content（写作：写文档、做表格/PPT、整理笔记）、dev（开发：写代码、建空间、自动化脚本）、ops（运营：日程、提醒、定时巡检、跟进催办）、qa（质检：核对事实、数字、链接，查遗漏）。员工只按工种称呼，不要写部门。`,
            preferred
              ? `负责人点名【${TRADE_NAMES[preferred]}】听令：主要工作优先派给 ${preferred}，拆解结果必须包含至少一个 ${preferred} 子任务且排在前面；其他工种只在确实需要配合或验收时才加。`
              : ``,
            `只分派真正需要的工种，不要凑数；涉及对外交付或事实结论时，最后安排 qa 验收。每个子任务的指令要具体：做什么、产出什么形式、关键注意点。`,
          ]
            .filter(Boolean)
            .join("\n"),
          {
            schema: dispatchPlanSchema,
            system: "你是调度员，AI 公司的总经理，负责把负责人的任务拆解并分派给各工种。用中文，只按工种称呼员工。",
            timeout_secs: 60,
          },
        );
        summary = tradeWording(result.summary);
        plan = result.subtasks.map((item) => ({
          department: item.department,
          title: tradeWording(item.title),
          instruction: tradeWording(item.instruction),
        }));
        // 点名听令必须落到实处：拆解漏了被点名的工种就补上主责子任务。
        if (preferred && !plan.some((item) => item.department === preferred)) {
          plan.unshift({
            department: preferred,
            title: args.title,
            instruction: `负责人点名${TRADE_NAMES[preferred]}听令，你是这单的主责：${args.brief || args.title}`,
          });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await log(ctx, {
          taskId: task.id,
          department: "coordinator",
          kind: "system",
          message: `自动拆解失败（${message}），已改为调度员直接接单。`,
        });
      }

      const inserted = await db
        .insert(schema.subtasks)
        .values(
          plan.map((item, index) => ({
            taskId: task.id,
            department: item.department,
            title: item.title,
            instruction: item.instruction,
            sort: index,
          })),
        )
        .returning();

      await db
        .update(schema.tasks)
        .set({ dispatchSummary: summary, lastProgressAt: new Date(), updatedAt: new Date() })
        .where(eq(schema.tasks.id, task.id));
      const trades = [...new Set(plan.map((p) => TRADE_NAMES[p.department]))].join("、");
      await log(ctx, {
        taskId: task.id,
        department: "coordinator",
        kind: "dispatch",
        message: `负责人下发「${args.title}」${preferred ? `，点名${TRADE_NAMES[preferred]}听令` : ""}。调度员调度：${summary}（分派：${trades}）`,
      });

      const fresh = await loadTask(ctx, task.id);
      const { spawned, error } = await spawnExecution(ctx, fresh, inserted);
      ctx.invalidateQueries();
      return { taskId: task.id, dispatchSummary: summary, spawned, spawnError: error };
    },
  }),

  redispatchTask: defineAction({
    description: "重新调度一个待调度/受阻/失败/被退回的任务，可附带负责人的补充意见；保留已完成子任务，受阻子任务重置后重新派发。",
    request: z.object({
      taskId: z.number().int().positive(),
      feedback: z.string().trim().max(2000).default(""),
    }),
    response: z.object({ spawned: z.boolean(), spawnError: z.string().nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const task = await loadTask(ctx, args.taskId);
      if (task.status === "delivered" || task.status === "cancelled") {
        throw new Error("该任务已结束，不能重新调度。");
      }
      const subtasks = await resetSubtasks(ctx, task.id, task.status === "review" ? "all" : "keepDone");
      await db
        .update(schema.tasks)
        .set({
          status: "waiting",
          retryCount: 0,
          nextRetryAt: null,
          escalationLevel: 0,
          lastProgressAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(schema.tasks.id, task.id));
      if (args.feedback) {
        await log(ctx, {
          taskId: task.id,
          kind: "note",
          message: `负责人意见：${args.feedback}`,
        });
      }
      const fresh = await loadTask(ctx, task.id);
      const { spawned, error } = await spawnExecution(
        ctx,
        { ...fresh, blockedReason: task.blockedReason, blockedSince: task.blockedSince, status: task.status },
        subtasks,
        args.feedback || undefined,
        { resolution: "负责人选择重新调度，调度员已重新派发各工种" },
      );
      ctx.invalidateQueries();
      return { spawned, spawnError: error };
    },
  }),

  resolveBlocked: defineAction({
    description:
      "负责人一键解阻：approve 批准继续（受阻/失败立即续跑，无进展则继续等待，待验收则验收通过）、redispatch 重新调度（保留已完成子任务）、redo 退回重做（全部子任务重置）、cancel 取消任务。解阻结果与等待时长记入交付记录。",
    request: z.object({
      taskId: z.number().int().positive(),
      mode: z.enum(["approve", "redispatch", "redo", "cancel"]),
      note: z.string().trim().max(2000).default(""),
    }),
    response: z.object({
      spawned: z.boolean(),
      spawnError: z.string().nullable(),
      status: z.string(),
      message: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const task = await loadTask(ctx, args.taskId);
      if (task.status === "delivered" || task.status === "cancelled") {
        throw new Error("该任务已结束，无需解阻。");
      }
      const note = args.note.trim();

      if (args.mode === "cancel") {
        await clearBlocked(ctx, task, `负责人取消任务${note ? `（${note}）` : ""}，不再重试`, "cancelled");
        await log(ctx, {
          taskId: task.id,
          kind: "note",
          message: `负责人取消了「${task.title}」${note ? `：${note}` : ""}。`,
        });
        ctx.invalidateQueries();
        return { spawned: false, spawnError: null, status: "cancelled", message: "任务已取消，不再重试。" };
      }

      if (args.mode === "approve" && task.status === "review") {
        await clearBlocked(ctx, task, "负责人验收通过", "delivered");
        await log(ctx, {
          taskId: task.id,
          kind: "delivery",
          message: `负责人验收通过「${task.title}」。${task.retrospective ? `复盘沉淀：${task.retrospective}` : ""}`,
        });
        ctx.invalidateQueries();
        return { spawned: false, spawnError: null, status: "delivered", message: "已验收通过，任务交付完成。" };
      }

      if (args.mode === "approve" && task.status === "in_progress") {
        // Stalled but possibly still running: approving means keep
        // waiting, reset the stall clock, do not spawn a duplicate.
        await clearBlocked(ctx, task, `负责人批准继续等待${note ? `（${note}）` : ""}，暂不重新调度`, "in_progress");
        ctx.invalidateQueries();
        return {
          spawned: false,
          spawnError: null,
          status: "in_progress",
          message: "已批准继续等待；若再长时间无进展，会再次升级提醒。",
        };
      }

      const subtasks = await resetSubtasks(ctx, task.id, args.mode === "redo" ? "all" : "keepDone");
      await db
        .update(schema.tasks)
        .set({
          status: "waiting",
          retryCount: 0,
          nextRetryAt: null,
          escalationLevel: 0,
          ...(args.mode === "redo"
            ? { deliverySummary: null, deliverables: null, retrospective: null }
            : {}),
          lastProgressAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(schema.tasks.id, task.id));
      if (note) {
        await log(ctx, { taskId: task.id, kind: "note", message: `负责人解阻意见：${note}` });
      }
      const feedback =
        args.mode === "approve"
          ? `负责人已批准继续${note ? `：${note}` : ""}。按已批准的方案立即续跑，不要再等确认；此前卡点：${task.blockedReason ?? "见交付记录"}`
          : args.mode === "redo"
            ? `负责人退回重做${note ? `：${note}` : ""}。全部子任务从头执行，旧交付不验收。`
            : `负责人选择重新调度${note ? `：${note}` : ""}。保留已完成子任务，受阻部分重新派发。`;
      const resolution =
        args.mode === "approve"
          ? "负责人批准继续，调度员已续跑"
          : args.mode === "redo"
            ? "负责人退回重做，调度员已从头调度"
            : "负责人选择重新调度，调度员已重新派发各工种";
      const fresh = await loadTask(ctx, task.id);
      const { spawned, error } = await spawnExecution(
        ctx,
        { ...fresh, blockedReason: task.blockedReason, blockedSince: task.blockedSince, status: task.status },
        subtasks,
        feedback,
        { resolution },
      );
      ctx.invalidateQueries();
      return {
        spawned,
        spawnError: error,
        status: spawned ? "in_progress" : "blocked",
        message: spawned
          ? `${resolution}。`
          : `解阻已记录，但执行未能启动（${error ?? "未知原因"}），已安排自动重试并在工作室标出。`,
      };
    },
  }),

  checkStalledTasks: defineAction({
    description:
      "巡检受阻/无进展/待验收任务：到期的可重试失败自动退避重试，长时间等待按级升级提醒并上报负责人；同态不重复上报。由空间打开时和定时巡检调用。",
    request: z.object({}),
    response: z.object({
      checked: z.number(),
      changed: z.number(),
      retried: z.number(),
      escalated: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const now = new Date();
      const rows = await db.select().from(schema.tasks).orderBy(asc(schema.tasks.id)).limit(200);
      const active = rows.filter((t) => t.status !== "delivered" && t.status !== "cancelled");
      let changed = 0;
      let retried = 0;
      const notices: EscalationNotice[] = [];

      for (const original of active) {
        let task = original;
        // Backfill legacy rows that predate blocked tracking.
        if (isBlockedState(task) && (!task.blockedSince || !task.blockedReason || !task.decisionNeeded)) {
          await db
            .update(schema.tasks)
            .set({
              blockedSince: task.blockedSince ?? task.updatedAt,
              blockedReason: task.blockedReason ?? task.deliverySummary ?? "任务受阻，原因未记录。",
              decisionNeeded: task.decisionNeeded ?? DEFAULT_DECISION,
              updatedAt: now,
            })
            .where(eq(schema.tasks.id, task.id));
          task = await loadTask(ctx, task.id);
          changed += 1;
        }
        if (!task.lastProgressAt) {
          await db
            .update(schema.tasks)
            .set({ lastProgressAt: task.updatedAt })
            .where(eq(schema.tasks.id, task.id));
          task = await loadTask(ctx, task.id);
        }

        const retryDue =
          task.retryCount < MAX_AUTO_RETRIES &&
          ((task.nextRetryAt !== null && task.nextRetryAt.getTime() <= now.getTime()) ||
            (task.status === "waiting" &&
              !task.agentTaskId &&
              now.getTime() - task.updatedAt.getTime() >= 10 * 60_000));
        if (retryDue && (isBlockedState(task) || task.status === "waiting")) {
          const attempt = task.retryCount + 1;
          const subtasks = await resetSubtasks(ctx, task.id, "keepDone");
          await db
            .update(schema.tasks)
            .set({
              status: "waiting",
              retryCount: attempt,
              nextRetryAt: null,
              escalationLevel: 0,
              lastProgressAt: now,
              updatedAt: now,
            })
            .where(eq(schema.tasks.id, task.id));
          await log(ctx, {
            taskId: task.id,
            department: "coordinator",
            kind: "system",
            message: `任务「${task.title}」开始第 ${attempt} 次自动重试（此前卡点：${task.blockedReason ?? "调度未能启动"}）。`,
          });
          const fresh = await loadTask(ctx, task.id);
          await spawnExecution(
            ctx,
            { ...fresh, blockedReason: task.blockedReason, blockedSince: task.blockedSince, status: task.status },
            subtasks,
            `这是系统第 ${attempt} 次自动重试。此前卡点：${task.blockedReason ?? "调度未能启动"}。请先判断卡点是否已解除；能继续就直接续跑，仍需负责人拍板就立刻用 reportTaskResult outcome="blocked" 写清 decisionNeeded，不要静默停滞。`,
            { resolution: `第 ${attempt} 次自动重试已启动，调度员续跑中` },
          );
          retried += 1;
          changed += 1;
          continue;
        }

        if (
          task.status === "waiting" &&
          now.getTime() - task.updatedAt.getTime() >= 10 * 60_000
        ) {
          // Legacy / orphaned waiting tasks must not sit silently:
          // surface them as blocked with the original wait start.
          const subtasks = await loadSubtasks(ctx, task.id);
          const blockedSubtask = subtasks.find((sub) => sub.status === "blocked");
          const reason =
            task.deliverySummary ??
            (blockedSubtask
              ? `${TRADE_NAMES[blockedSubtask.department]}「${blockedSubtask.title}」受阻：${blockedSubtask.result ?? "等待负责人决定。"}`
              : "任务长时间待调度无进展。");
          const updated = await markBlocked(ctx, task, {
            reason,
            since: task.updatedAt,
            department: blockedSubtask?.department ?? "coordinator",
          });
          const waitedMs = now.getTime() - task.updatedAt.getTime();
          const level = waitedMs >= 12 * HOUR ? 3 : waitedMs >= 4 * HOUR ? 2 : 1;
          await db
            .update(schema.tasks)
            .set({ escalationLevel: level })
            .where(eq(schema.tasks.id, task.id));
          notices.push({
            task: updated,
            level,
            reason: `受阻已等待 ${formatDuration((now.getTime() - task.updatedAt.getTime()) / 1000)}，卡点：${reason}`,
            decision: updated.decisionNeeded ?? DEFAULT_DECISION,
            waitedSeconds: Math.round((now.getTime() - task.updatedAt.getTime()) / 1000),
          });
          changed += 1;
          continue;
        }

        const notice = await escalateIfDue(ctx, task, now);
        if (notice) {
          notices.push(notice);
          changed += 1;
        }
      }

      await reportEscalations(ctx, notices);
      if (changed > 0) ctx.invalidateQueries();
      return { checked: active.length, changed, retried, escalated: notices.length };
    },
  }),

  updateSubtask: defineAction({
    description:
      "更新一个子任务的状态和产出（调度员执行中回写进度，负责人也可手动推进）。标为 blocked 时 result 写清卡点，任务会立刻显眼上报受阻；恢复时记录解阻与等待时长。",
    request: z.object({
      subtaskId: z.number().int().positive(),
      status: z.enum(["pending", "in_progress", "done", "blocked"]),
      result: z.string().trim().max(4000).optional(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [subtask] = await db
        .select()
        .from(schema.subtasks)
        .where(eq(schema.subtasks.id, args.subtaskId))
        .limit(1);
      if (!subtask) throw new Error("子任务不存在，可能已被删除。");
      const task = await loadTask(ctx, subtask.taskId);
      const now = new Date();
      const result = args.result !== undefined ? tradeWording(args.result) : undefined;
      const unchanged =
        subtask.status === args.status && (result === undefined || (result || null) === subtask.result);
      if (unchanged) return { ok: true }; // same state: no log spam

      const wasBlocked = subtask.status === "blocked";
      const blockedReason =
        args.status === "blocked"
          ? result || subtask.blockedReason || `${TRADE_NAMES[subtask.department]}子任务受阻，等待处理。`
          : null;
      await db
        .update(schema.subtasks)
        .set({
          status: args.status,
          ...(result !== undefined ? { result: result || null } : {}),
          blockedReason,
          blockedSince:
            args.status === "blocked" ? (wasBlocked ? (subtask.blockedSince ?? now) : now) : null,
          updatedAt: now,
        })
        .where(eq(schema.subtasks.id, args.subtaskId));

      const statusLabel = {
        pending: "待开始",
        in_progress: "开始执行",
        done: "已完成",
        blocked: "受阻",
      }[args.status];
      await log(ctx, {
        taskId: subtask.taskId,
        department: subtask.department,
        kind: args.status === "blocked" ? "alert" : "progress",
        message: `${args.status === "blocked" ? "⚠ " : ""}${TRADE_NAMES[subtask.department]}「${subtask.title}」${statusLabel}${result ? `：${result}` : ""}`,
      });
      await db
        .update(schema.tasks)
        .set({ lastProgressAt: now, updatedAt: now })
        .where(eq(schema.tasks.id, task.id));

      if (args.status === "blocked" && task.status !== "delivered" && task.status !== "cancelled") {
        await markBlocked(ctx, await loadTask(ctx, task.id), {
          reason: `${TRADE_NAMES[subtask.department]}「${subtask.title}」受阻：${blockedReason}`,
          department: subtask.department,
        });
      } else if (wasBlocked && args.status !== "blocked") {
        const remaining = (await loadSubtasks(ctx, task.id)).filter((s) => s.status === "blocked");
        const fresh = await loadTask(ctx, task.id);
        if (remaining.length === 0 && isBlockedState(fresh) && !fresh.nextRetryAt) {
          await clearBlocked(
            ctx,
            fresh,
            `${TRADE_NAMES[subtask.department]}子任务已恢复为${statusLabel}`,
            "in_progress",
          );
        }
      } else if (
        (args.status === "in_progress" || args.status === "done") &&
        task.status === "in_progress" &&
        task.escalationLevel > 0
      ) {
        await clearBlocked(ctx, await loadTask(ctx, task.id), "执行已恢复进展回写", "in_progress");
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  reportTaskResult: defineAction({
    description:
      "Coordinator 回写任务结果：delivered 进入待验收；blocked 记录卡点与需要负责人决定的问题并显眼上报；failed 记录失败，retryable=true 的临时失败自动退避重试。附交付摘要、交付物清单和复盘沉淀。",
    request: z.object({
      taskId: z.number().int().positive(),
      outcome: z.enum(["delivered", "blocked", "failed"]),
      deliverySummary: z.string().trim().min(1).max(6000),
      deliverables: z.string().trim().max(4000).default(""),
      retrospective: z.string().trim().max(2000).default(""),
      decisionNeeded: z.string().trim().max(2000).default(""),
      retryable: z.boolean().default(false),
    }),
    response: z.object({ ok: z.boolean(), status: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const task = await loadTask(ctx, args.taskId);
      if (task.status === "cancelled") {
        throw new Error("该任务已被负责人取消，不再接收结果回写。");
      }
      const summary = tradeWording(args.deliverySummary);
      const now = new Date();
      await db
        .update(schema.tasks)
        .set({
          deliverySummary: summary,
          deliverables: args.deliverables || null,
          retrospective: args.retrospective ? tradeWording(args.retrospective) : null,
          lastProgressAt: now,
          updatedAt: now,
        })
        .where(eq(schema.tasks.id, task.id));

      if (args.outcome === "delivered") {
        const subtasks = await loadSubtasks(ctx, task.id);
        for (const subtask of subtasks) {
          if (subtask.status !== "done" || subtask.blockedReason) {
            await db
              .update(schema.subtasks)
              .set({ status: "done", blockedReason: null, blockedSince: null, updatedAt: now })
              .where(eq(schema.subtasks.id, subtask.id));
          }
        }
        const fresh = await loadTask(ctx, task.id);
        await clearBlocked(ctx, fresh, "调度员已交付，等待负责人验收", "review");
        await log(ctx, {
          taskId: task.id,
          department: "coordinator",
          kind: "delivery",
          message: `调度员交付「${task.title}」，待负责人验收：${summary}`,
        });
        ctx.invalidateQueries();
        return { ok: true, status: "review" };
      }

      if (args.outcome === "blocked") {
        const fresh = await loadTask(ctx, task.id);
        const updated = await markBlocked(ctx, fresh, {
          reason: summary,
          decisionNeeded: args.decisionNeeded || DEFAULT_DECISION,
          status: "blocked",
          nextRetryAt: null,
        });
        ctx.invalidateQueries();
        return { ok: true, status: updated.status };
      }

      // failed
      const canRetry = args.retryable && task.retryCount < MAX_AUTO_RETRIES;
      const nextRetryAt = canRetry
        ? new Date(now.getTime() + (RETRY_BACKOFF_MS[task.retryCount] ?? 60_000))
        : null;
      const fresh = await loadTask(ctx, task.id);
      const updated = await markBlocked(ctx, fresh, {
        reason: summary,
        decisionNeeded: canRetry
          ? "暂无需负责人决定，系统会自动重试；重试耗尽会再上报。"
          : args.retryable
            ? `自动重试已耗尽（共 ${task.retryCount} 次）。${args.decisionNeeded || DEFAULT_DECISION}`
            : args.decisionNeeded || DEFAULT_DECISION,
        status: "failed",
        nextRetryAt,
      });
      ctx.invalidateQueries();
      return { ok: true, status: updated.status };
    },
  }),

  acceptTask: defineAction({
    description: "负责人验收通过，把任务标记为已交付，并清掉受阻/升级标记（历史保留在交付记录）。",
    request: z.object({ taskId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const task = await loadTask(ctx, args.taskId);
      await clearBlocked(ctx, task, "负责人验收通过", "delivered");
      await log(ctx, {
        taskId: task.id,
        kind: "delivery",
        message: `负责人验收通过「${task.title}」。${task.retrospective ? `复盘沉淀：${task.retrospective}` : ""}`,
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  cancelTask: defineAction({
    description: "负责人取消一个任务，停止自动重试；受阻原因与等待时长保留在交付记录。",
    request: z.object({ taskId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const task = await loadTask(ctx, args.taskId);
      await clearBlocked(ctx, task, "负责人取消任务，不再重试", "cancelled");
      await log(ctx, { taskId: task.id, kind: "note", message: `负责人取消了「${task.title}」。` });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteTask: defineAction({
    description: "删除一个任务及其子任务（交付记录保留）。",
    request: z.object({ taskId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const task = await loadTask(ctx, args.taskId);
      await db.batch([
        db.delete(schema.subtasks).where(eq(schema.subtasks.taskId, task.id)),
        db.delete(schema.tasks).where(eq(schema.tasks.id, task.id)),
      ]);
      await log(ctx, { taskId: null, kind: "note", message: `负责人删除了任务「${task.title}」。` });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  addNote: defineAction({
    description: "负责人给某个任务加一条批注，进入交付记录。",
    request: z.object({
      taskId: z.number().int().positive(),
      message: z.string().trim().min(1, "批注不能为空").max(1000),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const task = await loadTask(ctx, args.taskId);
      await log(ctx, { taskId: task.id, kind: "note", message: `负责人批注：${args.message}` });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
