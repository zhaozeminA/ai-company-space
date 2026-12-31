import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Bot,
  Box,
  Briefcase,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Code,
  CreditCard,
  Gamepad2,
  History,
  LoaderCircle,
  MessageSquarePlus,
  NotebookPen,
  PenLine,
  Radar,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  Send,
  ShieldCheck,
  ShoppingBag,
  Sunrise,
  Trash2,
  TriangleAlert,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";
import { Studio3D, type StudioAction, type StudioDept } from "./Studio3D";

const FIELDS = actionFields<typeof Actions>();

type Board = ApiResponse<typeof api, "getBoard">;
type Task = Board["tasks"][number];
type Subtask = Board["subtasks"][number];
type LogEntry = Board["log"][number];
type Department = Subtask["department"];
type Priority = Task["priority"];

/* Virtual office roster: people are labelled by trade only （调度 / 调研 /
   写作 / 开发 / 运营 / 质检）. Colour lives only on the icon square;
   names and copy stay in the three-level greyscale, green marks
   online / done. */
const DEPARTMENTS: {
  id: Department;
  name: string;
  glyph: string;
  lead: string;
  floor: string;
  duty: string;
  icon: LucideIcon;
}[] = [
  { id: "research", name: "调研", glyph: "研", lead: "调研员", floor: "情报工位", duty: "查资料、做调研、比方案，产出带来源的结论", icon: Search },
  { id: "content", name: "写作", glyph: "写", lead: "写作者", floor: "创作工位", duty: "写文档、做表格与 PPT、整理笔记，把结论变成交付物", icon: PenLine },
  { id: "dev", name: "开发", glyph: "开", lead: "开发者", floor: "工程工位", duty: "写代码、建空间、搞自动化脚本，把想法变成能用的工具", icon: Code },
  { id: "ops", name: "运营", glyph: "营", lead: "运营员", floor: "值守工位", duty: "管日程与提醒、定时巡检、跟进催办，没事不打扰", icon: CalendarClock },
  { id: "qa", name: "质检", glyph: "检", lead: "质检员", floor: "验收工位", duty: "交付前核对事实、数字、链接，查遗漏，沉淀有效方法", icon: ShieldCheck },
];

const DEPT_NAME: Record<Department, string> = {
  coordinator: "调度",
  research: "调研",
  content: "写作",
  dev: "开发",
  ops: "运营",
  qa: "质检",
};

/** One-character badge per trade (调度 and 调研 would otherwise collide). */
const TRADE_GLYPH: Record<Department, string> = {
  coordinator: "调",
  research: "研",
  content: "写",
  dev: "开",
  ops: "营",
  qa: "检",
};

/** Older stored summaries/logs may still use the pre-trade names; show
 *  them in today's trade wording without touching the stored rows. */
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

/* Hex twins of the --trade-* theme tokens, for the 3D studio materials. */
const DEPT_COLOR: Record<Department, string> = {
  coordinator: "#1a1a1a",
  research: "#0e7490",
  content: "#c2410c",
  dev: "#1e40af",
  ops: "#6d28d9",
  qa: "#be185d",
};

const TASK_STATUS: Record<Task["status"], { label: string; className: string; dot: string }> = {
  waiting: { label: "待调度", className: "bg-[var(--surface-2)] text-[var(--warn)]", dot: "bg-[var(--warn)]" },
  in_progress: { label: "执行中", className: "bg-[var(--surface-2)] text-[var(--text)]", dot: "bg-[var(--text)] animate-pulse" },
  blocked: { label: "受阻", className: "bg-[var(--danger)] text-white", dot: "bg-white animate-pulse" },
  review: { label: "待验收", className: "bg-[var(--accent-soft)] text-[var(--accent)]", dot: "bg-[var(--accent)]" },
  delivered: { label: "已交付", className: "bg-[var(--accent)] text-[var(--on-accent)]", dot: "bg-[var(--on-accent)]" },
  failed: { label: "执行失败", className: "bg-[var(--danger-soft)] text-[var(--danger)]", dot: "bg-[var(--danger)]" },
  cancelled: { label: "已取消", className: "bg-[var(--surface-2)] text-[var(--dim)]", dot: "bg-[var(--dim)]" },
};

const SUBTASK_STATUS: Record<Subtask["status"], string> = {
  pending: "待开始",
  in_progress: "执行中",
  done: "已完成",
  blocked: "受阻",
};

const PRIORITY_LABEL: Record<Priority, string> = { high: "高", normal: "中", low: "低" };

function formatWaitSeconds(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} 秒`;
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} 分钟`;
  if (seconds < 48 * 3600) {
    const hours = seconds / 3600;
    return `${hours >= 10 ? Math.round(hours) : hours.toFixed(1)} 小时`;
  }
  return `${(seconds / 86400).toFixed(1)} 天`;
}

type Attention = {
  kind: "blocked" | "failed" | "stalled" | "review";
  sinceMs: number;
  waitedSeconds: number;
  reason: string;
  decision: string;
  /** True when the owner must decide now (false while auto-retry runs). */
  needsDecision: boolean;
  autoRetry: boolean;
};

/** Where a task is stuck, since when, and what the owner must decide. */
function taskAttention(task: Task, nowMs: number): Attention | null {
  const parse = (iso: string | null) => (iso ? new Date(iso).getTime() : NaN);
  if (task.status === "blocked" || task.status === "failed") {
    const sinceMs = parse(task.blockedSince) || parse(task.updatedAt);
    const nextRetryMs = parse(task.nextRetryAt);
    const autoRetry = Number.isFinite(nextRetryMs) && nextRetryMs > nowMs;
    return {
      kind: task.status,
      sinceMs,
      waitedSeconds: Math.max(0, (nowMs - sinceMs) / 1000),
      reason: tradeWording(task.blockedReason ?? task.deliverySummary ?? "任务受阻，原因未记录。"),
      decision: tradeWording(
        task.decisionNeeded ?? "需要负责人决定：批准继续、重新调度、退回重做，或取消任务。",
      ),
      needsDecision: !autoRetry,
      autoRetry,
    };
  }
  if (task.status === "waiting") {
    const sinceMs = parse(task.updatedAt);
    if (nowMs - sinceMs >= 10 * 60_000) {
      return {
        kind: "blocked",
        sinceMs,
        waitedSeconds: Math.max(0, (nowMs - sinceMs) / 1000),
        reason: tradeWording(task.deliverySummary ?? "任务长时间待调度无进展。"),
        decision: "需要负责人决定：批准继续、重新调度、退回重做，或取消任务。",
        needsDecision: true,
        autoRetry: false,
      };
    }
    return null;
  }
  if (task.status === "in_progress") {
    const sinceMs = parse(task.lastProgressAt) || parse(task.updatedAt);
    if (task.escalationLevel > 0 || nowMs - sinceMs >= 45 * 60_000) {
      return {
        kind: "stalled",
        sinceMs,
        waitedSeconds: Math.max(0, (nowMs - sinceMs) / 1000),
        reason: tradeWording(task.blockedReason ?? "执行长时间无进展回写。"),
        decision: tradeWording(
          task.decisionNeeded ??
            "需要负责人决定：批准继续等待、重新调度（适合确认原执行已停时）、退回重做，或取消任务。",
        ),
        needsDecision: true,
        autoRetry: false,
      };
    }
  }
  if (task.status === "review") {
    const sinceMs = parse(task.lastProgressAt) || parse(task.updatedAt);
    if (task.escalationLevel > 0 || nowMs - sinceMs >= 4 * 3600_000) {
      return {
        kind: "review",
        sinceMs,
        waitedSeconds: Math.max(0, (nowMs - sinceMs) / 1000),
        reason: "交付后长时间等待验收。",
        decision: "需要负责人决定：验收通过，或退回重做并说明改哪里。",
        needsDecision: true,
        autoRetry: false,
      };
    }
  }
  return null;
}

const PRESETS: { label: string; icon: LucideIcon; title: string; brief: string }[] = [
  {
    label: "晨间简报",
    icon: Sunrise,
    title: "生成今日晨间简报",
    brief: "汇总今天的日程、待办任务、昨日进展和需要我拍板的事项，简洁汇报；发现逾期或风险单独标出。",
  },
  {
    label: "定时巡检",
    icon: Radar,
    title: "建立定时巡检",
    brief: "请帮我建好巡检安排：没变化不打扰，有变化才汇报。\n盯的事情：\n检查频率：\n什么变化需要汇报：",
  },
  {
    label: "调研对比",
    icon: Scale,
    title: "调研并对比方案",
    brief: "要调研什么：\n对比维度：\n预算或约束：\n产出带来源的对比表，并给出明确推荐和理由。",
  },
  {
    label: "复盘沉淀",
    icon: NotebookPen,
    title: "复盘最近完成的工作",
    brief: "回顾最近交付的任务，把有效的方法、踩过的坑沉淀成可复用的清单；以后遇到同类任务直接套用。",
  },
];

/* Automation spaces, replicated locally as dispatchable templates.
   Picking one fills the composer; the owner edits the blanks, then
   The coordinator builds the recurring patrol as part of the task itself.
   Status on each card is computed from real tasks, never invented. */
type Automation = {
  id: string;
  name: string;
  desc: string;
  icon: LucideIcon;
  color: string;
  keywords: string[];
  title: string;
  brief: string;
};

const AUTOMATIONS: Automation[] = [
  {
    id: "workbench",
    name: "员工工作台",
    desc: "自动或手动派单给各工种，随时看谁在忙、做到哪一步",
    icon: Briefcase,
    color: "#111111",
    keywords: ["员工工作台", "派单"],
    title: "员工工作台：梳理待办并派单",
    brief: "请检查当前任务看板：把待调度、受阻和逾期的任务梳理出来，能自动推进的直接分派给对应工种执行，需要我拍板的单独列出来问我；最后汇报每个工种手头在做什么。",
  },
  {
    id: "deals",
    name: "优惠雷达",
    desc: "每日扫描电商优惠，汇总值得下手的情报，没好价不打扰",
    icon: ShoppingBag,
    color: "#b45309",
    keywords: ["优惠雷达", "优惠"],
    title: "建立优惠雷达：每日扫描电商优惠",
    brief: "请建好每日巡检：扫描我关心的品类和平台的优惠、券和好价，汇总成情报汇报；价格和优惠必须核实并附来源链接，没有值得下手的就不打扰。未经我确认不要下单付款。\n关心的品类：\n常逛的平台：\n心理价位：",
  },
  {
    id: "free-games",
    name: "免费入库",
    desc: "每日扫 Epic / Steam 免费游戏，记下入库与实际省了多少",
    icon: Gamepad2,
    color: "#4338ca",
    keywords: ["免费入库", "免费游戏"],
    title: "建立免费入库：每日扫 Epic / Steam 免费游戏",
    brief: "请建好每日巡检：查看 Epic、Steam 官方的限时免费游戏，列出游戏名、领取截止时间和官方链接；原价只有在官方页面核实到才记录，用来算实际省了多少，核实不到就不写金额。先汇报清单，等我确认再领取，不要编造省钱数字。",
  },
  {
    id: "patrol",
    name: "每日巡检守护",
    desc: "每天盯着你关心的事情，有变化才汇报，没事不打扰",
    icon: Radar,
    color: "#0f766e",
    keywords: ["巡检守护", "每日巡检"],
    title: "建立每日巡检守护",
    brief: "请帮我建好每日巡检：没变化不打扰，有变化才汇报，并说明变化意味着什么、建议怎么处理。\n盯的事情：\n每天几点检查：\n什么变化需要汇报：",
  },
  {
    id: "sync",
    name: "空间状态同步",
    desc: "定期同步各空间的任务与状态，汇总成一页看清全局",
    icon: RefreshCw,
    color: "#1d4ed8",
    keywords: ["状态同步", "空间状态"],
    title: "建立空间状态同步",
    brief: "请定期汇总我各个空间的状态：进行中的任务、待验收的交付、逾期的事项，整理成一页汇报；发现互相冲突或重复的安排单独标出。\n要同步的空间：\n汇总频率：",
  },
  {
    id: "payment",
    name: "支付风险监控",
    desc: "盯账单到期与异常扣费，提前提醒；只提醒，绝不代付",
    icon: CreditCard,
    color: "#be123c",
    keywords: ["支付风险", "支付监控"],
    title: "建立支付风险监控提醒",
    brief: "请帮我盯支付风险：账单到期、自动续费、异常扣费提前提醒我，并说明金额、时间和建议处理方式。只提醒，不付款、不转账，任何支付都要等我确认。\n要盯的账单或订阅：\n提前几天提醒：",
  },
];

function formatTime(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatDue(due: string): string {
  const d = new Date(`${due}T00:00:00`);
  if (Number.isNaN(d.getTime())) return due;
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

const CARD = "rounded-[var(--radius)] bg-[var(--surface)] shadow-[0_8px_30px_rgba(17,17,17,0.06)]";

function IconSquare({ icon: Icon, color, size = 44 }: { icon: LucideIcon; color: string; size?: number }) {
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-xl text-white"
      style={{ background: color, width: size, height: size }}
      aria-hidden
    >
      <Icon size={Math.round(size * 0.52)} />
    </span>
  );
}

type PresetFill = { label: string; title: string; brief: string; nonce: number };

/** Everything happens inside the studio: scene objects and floating
 *  chips open one of these drawer panels over the 3D room. */
type BoardFilter = "all" | "blocked" | "active" | "review" | "delivered";

type Panel =
  | { kind: "dispatch"; trade?: Department }
  | { kind: "board"; filter?: BoardFilter; robot?: Department | "all" }
  | { kind: "archive" }
  | { kind: "automation" }
  | { kind: "dept"; id: Department };

export function App() {
  const queryClient = useQueryClient();
  const board = useQuery({
    queryKey: ["board"],
    queryFn: () => api.getBoard({}),
    refetchInterval: 30_000,
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["board"] });
  const [presetFill, setPresetFill] = useState<PresetFill | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  /** 点人听令：被叫到调度台前的员工（nonce 让重复点同一个人也生效）。 */
  const [summon, setSummon] = useState<{ id: Department; nonce: number } | null>(null);
  /** 员工实时动态（3D 场景按真实任务状态 + 当前行为上报）。 */
  const [activities, setActivities] = useState<Record<string, string>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const checkingRef = useRef(false);

  // Waiting durations tick live; the stall patrol runs on open and
  // every minute (plus a scheduled patrol when the space is closed):
  // due auto-retries fire, long waits escalate level by level.
  useEffect(() => {
    const tick = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(tick);
  }, []);
  useEffect(() => {
    let cancelled = false;
    const runCheck = async () => {
      if (checkingRef.current) return;
      checkingRef.current = true;
      try {
        const result = await api.checkStalledTasks({});
        if (!cancelled && result.changed > 0) {
          queryClient.invalidateQueries({ queryKey: ["board"] });
        }
      } catch {
        // Patrol failure must not break the studio; next tick retries.
      } finally {
        checkingRef.current = false;
      }
    };
    void runCheck();
    const patrol = window.setInterval(() => void runCheck(), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(patrol);
    };
  }, [queryClient]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPanel(null);
        setSummon(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const data = board.data;
  const tasks = useMemo(() => data?.tasks ?? [], [data]);
  const subtasks = useMemo(() => data?.subtasks ?? [], [data]);
  const log = data?.log ?? [];

  const attentionList = useMemo(
    () =>
      tasks
        .map((task) => ({ task, attention: taskAttention(task, nowMs) }))
        .filter(
          (entry): entry is { task: Task; attention: Attention } => entry.attention !== null,
        )
        .sort((a, b) => b.attention.waitedSeconds - a.attention.waitedSeconds),
    [tasks, nowMs],
  );
  const decisionList = attentionList.filter((entry) => entry.attention.needsDecision);
  const autoRetryList = attentionList.filter((entry) => entry.attention.autoRetry);
  const longestWait = attentionList[0]?.attention.waitedSeconds ?? 0;

  const counts = useMemo(
    () => ({
      online: DEPARTMENTS.length + 1,
      active: tasks.filter((t) => t.status === "in_progress" || t.status === "waiting").length,
      review: tasks.filter((t) => t.status === "review").length,
      delivered: tasks.filter((t) => t.status === "delivered").length,
      blocked: decisionList.filter((entry) => entry.attention.kind !== "review").length,
      attention: attentionList.length,
    }),
    [tasks, attentionList, decisionList],
  );

  /* 3D studio roster: employee state computed from real tasks/subtasks,
     idle / 0 when the board is empty — nothing invented. */
  const studioDepartments = useMemo<StudioDept[]>(() => {
    const doingTask = tasks.find((t) => t.status === "in_progress");
    const waiting = tasks.filter((t) => t.status === "waiting").length;
    const blockedTasks = tasks.filter(
      (t) =>
        t.status === "blocked" ||
        t.status === "failed" ||
        (t.status === "in_progress" && t.escalationLevel > 0) ||
        (t.status === "waiting" && nowMs - new Date(t.updatedAt).getTime() >= 10 * 60_000),
    );
    const blockedTaskIds = new Set(blockedTasks.map((t) => t.id));
    const coordinator: StudioDept = {
      id: "coordinator",
      name: "调度",
      glyph: TRADE_GLYPH.coordinator,
      lead: "调度 · 调度员",
      floor: "中央调度台",
      duty: "接你的任务，拆解、分派、盯进度、验收，只在需要你拍板时找你",
      color: DEPT_COLOR.coordinator,
      statusLabel:
        blockedTasks.length > 0
          ? `受阻 ${blockedTasks.length} 件 · 需负责人决定`
          : doingTask
            ? `调度中 ${tasks.filter((t) => t.status === "in_progress").length} 件`
            : waiting > 0
              ? `待调度 ${waiting} 件`
              : "待命",
      busy: Boolean(doingTask),
      blocked: blockedTasks.length > 0,
      doingTitle: tradeWording(blockedTasks[0]?.title ?? doingTask?.title ?? "") || null,
      queued: waiting,
      blockedCount: blockedTasks.length,
      done: counts.delivered,
      review: counts.review,
      deliveredDone: counts.delivered,
    };
    const taskStatus = new Map(tasks.map((t) => [t.id, t.status]));
    const depts = DEPARTMENTS.map((dept) => {
      const mine = subtasks.filter((s) => s.department === dept.id);
      const doing = mine.find((s) => s.status === "in_progress");
      const queued = mine.filter((s) => s.status === "pending").length;
      const blockedSubtasks = mine.filter((s) => s.status === "blocked");
      const involvedBlocked = mine.filter(
        (s) => s.status !== "done" && blockedTaskIds.has(s.taskId),
      );
      const blockedCount = Math.max(blockedSubtasks.length, involvedBlocked.length > 0 ? 1 : 0);
      return {
        id: dept.id,
        name: dept.name,
        glyph: dept.glyph,
        lead: dept.lead,
        floor: dept.floor,
        duty: dept.duty,
        color: DEPT_COLOR[dept.id],
        statusLabel:
          blockedCount > 0
            ? `受阻 ${blockedCount}`
            : doing
              ? "忙碌中"
              : queued > 0
                ? `已接单 ${queued}`
                : "空闲",
        busy: Boolean(doing),
        blocked: blockedCount > 0,
        doingTitle: blockedSubtasks[0]
          ? tradeWording(blockedSubtasks[0].title)
          : doing
            ? tradeWording(doing.title)
            : null,
        queued,
        blockedCount,
        done: mine.filter((s) => s.status === "done").length,
        review: mine.filter((s) => s.status === "done" && taskStatus.get(s.taskId) === "review").length,
        deliveredDone: mine.filter(
          (s) => s.status === "done" && taskStatus.get(s.taskId) === "delivered",
        ).length,
      };
    });
    return [coordinator, ...depts];
  }, [tasks, subtasks, counts.delivered, nowMs]);

  const automationRunning = useMemo(
    () =>
      AUTOMATIONS.filter((automation) =>
        tasks.some(
          (t) =>
            automation.keywords.some((k) => t.title.includes(k)) &&
            ["waiting", "in_progress", "blocked", "failed", "review"].includes(t.status),
        ),
      ).length,
    [tasks],
  );

  /** 打开派单面板并叫人听令：trade 缺省/调度 = 总派单，点名工种则
   *  该员工立刻走到调度台前站好，面板预选该工种。 */
  const openDispatch = (trade: Department = "coordinator") => {
    setSummon({ id: trade, nonce: Date.now() });
    setPanel({ kind: "dispatch", trade });
  };

  const closePanel = () => {
    setPanel(null);
    setSummon(null);
  };

  const pickAutomation = (automation: Automation) => {
    setPresetFill({
      label: automation.name,
      title: automation.title,
      brief: automation.brief,
      nonce: Date.now(),
    });
    openDispatch();
  };

  const pickPreset = (preset: (typeof PRESETS)[number]) => {
    setPresetFill({ label: preset.label, title: preset.title, brief: preset.brief, nonce: Date.now() });
    openDispatch();
  };

  const openStudioAction = (action: StudioAction) => {
    if (action === "dispatch") {
      openDispatch();
    } else if (action.startsWith("summon:")) {
      // 点员工本人：他走到调度台听令，同时打开预选该工种的派单面板
      openDispatch(action.slice(7) as Department);
    } else if (action === "board" || action === "archive" || action === "automation") {
      setPanel({ kind: action });
    } else {
      setPanel({ kind: "dept", id: action.slice(5) as Department });
    }
  };

  const panelTitle =
    panel === null
      ? ""
      : panel.kind === "dispatch"
        ? panel.trade && panel.trade !== "coordinator"
          ? `点名派单 · ${DEPT_NAME[panel.trade]}听令`
          : "下发任务 · 调度台"
        : panel.kind === "board"
          ? panel.robot && panel.robot !== "all"
            ? `任务墙 · ${DEPT_NAME[panel.robot]}的工作`
            : "任务墙 · 任务看板"
          : panel.kind === "archive"
            ? "档案柜 · 交付记录"
            : panel.kind === "automation"
              ? "自动化机器人 · 模板派单"
              : `${DEPT_NAME[panel.id]} · 工位详情`;

  const chips: {
    label: string;
    icon: LucideIcon;
    panel: Panel;
    badge?: number;
    danger?: boolean;
  }[] = [
    { label: "下发任务", icon: Send, panel: { kind: "dispatch" } },
    {
      label: "任务墙",
      icon: ClipboardList,
      panel: { kind: "board", filter: counts.attention > 0 ? "blocked" : "all" },
      badge: counts.attention > 0 ? counts.attention : counts.review,
      danger: decisionList.length > 0,
    },
    { label: "自动化", icon: Bot, panel: { kind: "automation" }, badge: automationRunning },
    { label: "档案柜", icon: Archive, panel: { kind: "archive" }, badge: counts.delivered },
  ];

  return (
    <div className="flex h-[100dvh] flex-col bg-[var(--bg)] text-[var(--text)]">
      <main className="relative min-h-0 flex-1" aria-label="3D 工作室">
        <Studio3D
          departments={studioDepartments}
          counts={{
            active: counts.active,
            review: counts.review,
            delivered: counts.delivered,
            automation: automationRunning,
            blocked: counts.blocked,
            attention: counts.attention,
          }}
          onOpen={openStudioAction}
          paused={panel !== null && panel.kind !== "dispatch"}
          summon={summon}
          onActivity={setActivities}
        />

        {/* Live company stats, floating over the room */}
        <p
          className="absolute left-3 top-3 z-20 flex min-h-11 items-center whitespace-nowrap rounded-full bg-[var(--surface)]/92 px-3.5 text-xs font-bold tabular-nums shadow-md backdrop-blur sm:text-sm"
          aria-label={`在线员工 ${counts.online}，进行中 ${counts.active}，受阻需决定 ${counts.blocked}，待验收 ${counts.review}，累计交付 ${counts.delivered}`}
        >
          <span
            className={`mr-1.5 h-2 w-2 shrink-0 rounded-full ${counts.blocked > 0 ? "bg-[var(--danger)]" : "bg-[var(--accent)]"}`}
            aria-hidden
          />
          {counts.online}{" "}
          <span className="hidden min-[480px]:inline">在线</span> · 进行
          <span className="hidden min-[480px]:inline">中</span>{" "}{counts.active}
          {counts.blocked > 0 && <span className="text-[var(--danger)]">· 受阻 {counts.blocked}</span>}
          {" "}· 待验<span className="hidden min-[480px]:inline">收</span>{" "}{counts.review}
          <span className="hidden min-[480px]:inline">· 已交付 {counts.delivered}</span>
        </p>

        {/* Floating entrances (same panels the scene objects open) */}
        <div
          className="absolute inset-x-3 top-[68px] z-20 grid max-w-xl grid-cols-4 gap-2"
          role="group"
          aria-label="工作室功能入口"
        >
          {chips.map((chip) => {
            const active = panel?.kind === chip.panel.kind;
            return (
              <button
                key={chip.label}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  if (active) closePanel();
                  else if (chip.panel.kind === "dispatch") openDispatch();
                  else setPanel(chip.panel);
                }}
                className={`relative flex min-h-11 min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-full px-1.5 text-[13px] font-bold shadow-md backdrop-blur sm:gap-1.5 sm:px-4 sm:text-sm ${
                  active
                    ? "bg-[var(--accent)] text-[var(--on-accent)]"
                    : "bg-[var(--surface)]/92 text-[var(--text)]"
                }`}
              >
                <chip.icon size={16} aria-hidden />
                {chip.label}
                {chip.badge !== undefined && chip.badge > 0 && (
                  <span
                    className={`flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-[11px] font-extrabold tabular-nums ${
                      chip.danger && !active
                        ? "bg-[var(--danger)] text-white"
                        : active
                          ? "bg-[var(--on-accent)] text-[var(--accent)]"
                          : "bg-[var(--accent)] text-[var(--on-accent)]"
                    }`}
                    aria-label={`${chip.badge} 件`}
                  >
                    {chip.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Blocked alert: first thing seen on opening, never silent */}
        {counts.attention > 0 && !panel && (
          <button
            type="button"
            role="alert"
            onClick={() => setPanel({ kind: "board", filter: "blocked" })}
            aria-label={`${decisionList.length} 件任务受阻需要你决定，最久已等待 ${formatWaitSeconds(longestWait)}，点开处理`}
            className={`absolute inset-x-3 top-[124px] z-20 flex min-h-12 max-w-xl items-center gap-2 rounded-2xl px-4 py-2 text-left text-sm font-extrabold shadow-lg backdrop-blur ${
              decisionList.length > 0
                ? "bg-[var(--danger)] text-white"
                : "bg-[#b45309] text-white"
            }`}
          >
            <TriangleAlert size={19} aria-hidden className="shrink-0" />
            <span className="min-w-0 flex-1 leading-snug">
              {decisionList.length > 0
                ? `${decisionList.length} 件受阻需决定 · 已等 ${formatWaitSeconds(longestWait)}`
                : `${autoRetryList.length} 件失败自动重试中 · 已等 ${formatWaitSeconds(longestWait)}`}
              {decisionList.length > 0 && autoRetryList.length > 0
                ? ` · 另有 ${autoRetryList.length} 件自动重试中`
                : ""}
              <span className="block truncate text-xs font-semibold opacity-90">
                {attentionList[0]
                  ? `「${tradeWording(attentionList[0].task.title)}」${attentionList[0].attention.reason}`
                  : ""}
              </span>
            </span>
            <span className="shrink-0 rounded-full bg-white/20 px-3 py-1.5 text-xs font-extrabold">
              点开处理
            </span>
          </button>
        )}

        {board.isPending && (
          <p
            role="status"
            className="absolute left-1/2 top-1/2 z-20 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-full bg-[var(--surface)] px-5 py-3 text-sm font-bold shadow-lg"
          >
            <LoaderCircle size={17} className="animate-spin" aria-hidden /> 正在打开工作室…
          </p>
        )}
        {board.error && (
          <div
            role="alert"
            className="absolute left-1/2 top-1/2 z-20 w-[min(90vw,360px)] -translate-x-1/2 -translate-y-1/2 rounded-[var(--radius)] bg-[var(--surface)] p-5 text-center shadow-lg"
          >
            <p className="text-base font-bold">工作室数据没加载出来。</p>
            <button
              type="button"
              onClick={() => board.refetch()}
              className="mt-3 min-h-11 rounded-full bg-[var(--accent)] px-5 font-bold text-[var(--on-accent)]"
            >
              重新加载
            </button>
          </div>
        )}

        {/* Drawer panel over the room; close to return to the pure scene */}
        {panel && (
          <div className="absolute inset-0 z-30 flex items-end justify-center" role="presentation">
            <button
              type="button"
              aria-label="关闭面板，回到工作室"
              onClick={closePanel}
              className={`absolute inset-0 h-full w-full cursor-default ${panel.kind === "dispatch" ? "bg-black/10" : "bg-black/25"}`}
            />
            <section
              role="dialog"
              aria-modal="false"
              aria-label={panelTitle}
              className={`relative flex w-full flex-col overflow-hidden rounded-t-[28px] bg-[var(--bg)] shadow-[0_-12px_50px_rgba(17,17,17,0.25)] sm:mx-4 sm:max-w-2xl sm:rounded-t-[28px] ${panel.kind === "dispatch" ? "max-h-[64%]" : "max-h-[82%]"}`}
            >
              <header className="flex shrink-0 items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2.5">
                <span className="mx-auto absolute left-1/2 top-1.5 h-1 w-10 -translate-x-1/2 rounded-full bg-[var(--border)]" aria-hidden />
                <h2 className="min-w-0 flex-1 truncate pt-1 text-lg font-extrabold tracking-tight">{panelTitle}</h2>
                <button
                  type="button"
                  onClick={closePanel}
                  aria-label="关闭面板"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--surface-2)] font-bold"
                >
                  <X size={19} aria-hidden />
                </button>
              </header>
              <div className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-6 pt-4">
                {panel.kind === "dispatch" && (
                  <>
                    <p className="mb-3 text-sm leading-relaxed text-[var(--dim)]" role="status">
                      {panel.trade && panel.trade !== "coordinator"
                        ? `${DEPT_NAME[panel.trade]}正在调度台前听令（实时动态：${activities[panel.trade] ?? "听令路上"}）。这单优先派给${DEPT_NAME[panel.trade]}，调度员仍会拆解把关、需要时喊其他工种配合。`
                        : "调度员坐镇调度台：一句话下令，他拆解分派给调研、写作、开发、运营、质检，盯进度、验收后向你汇报。也可以点任意员工叫他来听令。"}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setSummon(null);
                        setPanel({ kind: "board", robot: panel.trade ?? "coordinator" });
                      }}
                      aria-label={`查看${DEPT_NAME[panel.trade ?? "coordinator"]}的工作看板，只显示他的工作内容`}
                      className="mb-3 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full bg-[var(--surface)] px-4 text-sm font-extrabold shadow-[0_4px_16px_rgba(17,17,17,0.06)]"
                    >
                      <ClipboardList size={16} aria-hidden />
                      查看{DEPT_NAME[panel.trade ?? "coordinator"]}的工作看板
                      <ChevronRight size={16} aria-hidden />
                    </button>
                    <Composer
                      onDone={invalidate}
                      presetFill={presetFill}
                      preferredTrade={panel.trade ?? "coordinator"}
                      onPickTrade={openDispatch}
                    />
                  </>
                )}
                {panel.kind === "automation" && (
                  <AutomationSpaces tasks={tasks} onPick={pickAutomation} onPickPreset={pickPreset} />
                )}
                {panel.kind === "board" && (
                  <TaskBoard
                    key={`${panel.filter ?? "all"}-${panel.robot ?? "all"}`}
                    tasks={tasks}
                    subtasks={subtasks}
                    nowMs={nowMs}
                    initialFilter={panel.filter ?? "all"}
                    initialRobot={panel.robot ?? "all"}
                    onChanged={invalidate}
                    onDispatch={() => openDispatch()}
                  />
                )}
                {panel.kind === "archive" && <ArchivePanel log={log} tasks={tasks} />}
                {panel.kind === "dept" && (
                  <DeptPanel
                    nowMs={nowMs}
                    deptId={panel.id}
                    info={studioDepartments.find((d) => d.id === panel.id)}
                    activity={activities[panel.id]}
                    tasks={tasks}
                    subtasks={subtasks}
                    onChanged={invalidate}
                    onDispatch={() => openDispatch()}
                    onSummon={() => openDispatch(panel.id)}
                    onOpenBoard={() => setPanel({ kind: "board", robot: panel.id })}
                  />
                )}
              </div>
            </section>
          </div>
        )}
      </main>

      {/* Bottom tab bar: the studio is the whole space */}
      <nav
        aria-label="主导航"
        className="shrink-0 border-t border-[var(--border)] bg-[var(--surface)] pb-safe"
      >
        <div className="mx-auto flex max-w-md justify-center px-4 py-1.5">
          <button
            type="button"
            aria-current="page"
            aria-label="工作室（当前）"
            onClick={closePanel}
            className="flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-2xl bg-[var(--accent-soft)] px-8 py-1 text-[var(--accent)]"
          >
            <Box size={22} aria-hidden />
            <span className="text-xs font-extrabold leading-none">工作室</span>
          </button>
        </div>
      </nav>
    </div>
  );
}

function AutomationSpaces({
  tasks,
  onPick,
  onPickPreset,
}: {
  tasks: Task[];
  onPick: (a: Automation) => void;
  onPickPreset: (preset: (typeof PRESETS)[number]) => void;
}) {
  const statusOf = (automation: Automation) => {
    const mine = tasks.filter((t) => automation.keywords.some((k) => t.title.includes(k)));
    const active = mine.filter((t) => ["waiting", "in_progress"].includes(t.status)).length;
    const review = mine.filter((t) => t.status === "review").length;
    const delivered = mine.filter((t) => t.status === "delivered").length;
    if (active > 0) return { label: `运行中 · ${active} 件`, running: true };
    if (review > 0) return { label: `待验收 · ${review} 件`, running: true };
    if (delivered > 0) return { label: `已交付 ${delivered} 件`, running: true };
    return { label: "未启用", running: false };
  };

  return (
    <div aria-label="自动化空间">
      <p className="text-sm leading-relaxed text-[var(--dim)]">
        点「派单」把模板填进下发框，补好细节就能启用；调度员会建好每日巡检，没变化不打扰。状态按真实任务计算。
      </p>
      <ul className="mt-4 grid gap-3 sm:grid-cols-2">
        {AUTOMATIONS.map((automation) => {
          const status = statusOf(automation);
          return (
            <li key={automation.id} className={`${CARD} flex items-center gap-3.5 p-4`}>
              <IconSquare icon={automation.icon} color={automation.color} />
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-bold leading-snug">{automation.name}</h3>
                <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">{automation.desc}</p>
                <p className="mt-2 flex items-center gap-1.5 text-xs font-semibold">
                  <span
                    className={`mr-1.5 h-2 w-2 shrink-0 rounded-full ${status.running ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`}
                    aria-hidden
                  />
                  <span className={status.running ? "text-[var(--accent)]" : "text-[var(--dim)]"}>{status.label}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => onPick(automation)}
                aria-label={`用「${automation.name}」模板下发任务`}
                className="flex min-h-11 shrink-0 items-center gap-0.5 rounded-full bg-[var(--surface-2)] px-3.5 text-sm font-bold hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
              >
                派单
                <ChevronRight size={16} aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>

      <h3 className="mt-6 flex items-center gap-2 text-base font-extrabold">
        <Zap size={18} aria-hidden /> 快捷模板
      </h3>
      <p className="mt-1 text-sm text-[var(--dim)]">晨间简报、定时巡检、调研对比、复盘沉淀，一键填入下发框。</p>
      <div className="mt-3 grid grid-cols-2 gap-2" role="group" aria-label="快捷下发模板">
        {PRESETS.map((preset) => (
          <button
            key={preset.label}
            type="button"
            onClick={() => onPickPreset(preset)}
            aria-label={`用「${preset.label}」模板下发任务`}
            className="flex min-h-11 items-center justify-center gap-1.5 rounded-2xl bg-[var(--surface)] px-3 text-sm font-bold shadow-[0_4px_16px_rgba(17,17,17,0.05)]"
          >
            <preset.icon size={16} aria-hidden />
            {preset.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Composer({
  onDone,
  presetFill,
  preferredTrade,
  onPickTrade,
}: {
  onDone: () => void;
  presetFill: PresetFill | null;
  /** 点人听令预选的工种；coordinator = 总派单。 */
  preferredTrade: Department;
  onPickTrade: (trade: Department) => void;
}) {
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const [priority, setPriority] = useState<Priority>("normal");
  const [dueDate, setDueDate] = useState("");
  const [titleError, setTitleError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!presetFill) return;
    setTitle(presetFill.title);
    setBrief(presetFill.brief);
    setTitleError("");
    setNotice(`已填入「${presetFill.label}」模板，补好空缺的细节后点「下发给调度员」。`);
  }, [presetFill]);

  const dispatch = useMutation({
    mutationFn: () =>
      api.dispatchTask({
        title: title.trim(),
        brief: brief.trim(),
        priority,
        dueDate: dueDate || null,
        preferredDepartment: preferredTrade === "coordinator" ? null : preferredTrade,
      }),
    onSuccess: (result) => {
      setTitle("");
      setBrief("");
      setDueDate("");
      setPriority("normal");
      setNotice(
        result.spawned
          ? `已下发。调度员调度：${tradeWording(result.dispatchSummary)}`
          : `任务已建好并完成拆解，但执行未能启动（${result.spawnError ?? "未知原因"}）。已标为受阻并安排自动重试，工作室会显眼提醒；重试耗尽后可在任务墙一键解阻。`,
      );
      onDone();
    },
    onError: (error) => setNotice(`下发失败：${error instanceof Error ? error.message : "请重试"}`),
    onSettled: onDone,
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) {
      setTitleError("先用一句话写清要做什么，比如「调研三款项目管理工具并给出推荐」。");
      return;
    }
    setTitleError("");
    setNotice("");
    dispatch.mutate();
  };

  return (
    <div aria-label="下发任务">
      <form onSubmit={submit} className={`${CARD} p-4 sm:p-6`}>
        <fieldset>
          <legend className="text-sm font-bold">叫谁听令</legend>
          <div className="mt-1.5 flex flex-wrap gap-2" role="group" aria-label="选择听令工种">
            {(
              [
                { id: "coordinator" as Department, label: "总派单 · 调度" },
                ...DEPARTMENTS.map((d) => ({ id: d.id, label: d.name })),
              ]
            ).map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={preferredTrade === option.id}
                aria-label={
                  option.id === "coordinator"
                    ? "总派单，由调度员拆解分派"
                    : `点名${option.label}听令，他会走到调度台前`
                }
                onClick={() => onPickTrade(option.id)}
                className={`min-h-11 rounded-full px-4 text-sm font-bold ${
                  preferredTrade === option.id
                    ? "bg-[var(--accent)] text-[var(--on-accent)]"
                    : "bg-[var(--surface-2)] text-[var(--dim)] hover:text-[var(--text)]"
                }`}
              >
                {option.label}
              </button>
            ))}
          </div>
        </fieldset>

        <div className="mt-4 flex flex-wrap gap-2" aria-label="快捷下发模板">
          {PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => {
                setTitle(preset.title);
                setBrief(preset.brief);
                setTitleError("");
                setNotice(`已填入「${preset.label}」模板，改好细节后下发。`);
              }}
              className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 text-sm font-semibold hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
            >
              <preset.icon size={16} aria-hidden />
              {preset.label}
            </button>
          ))}
        </div>

        <label htmlFor="task-title" className="mt-5 block text-sm font-bold">
          任务
        </label>
        <input
          {...FIELDS.dispatchTask.title}
          id="task-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="一句话说清要做什么"
          className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 text-base"
          aria-invalid={titleError ? true : undefined}
          aria-describedby={titleError ? "task-title-error" : undefined}
        />
        {titleError && (
          <p id="task-title-error" role="alert" className="mt-1.5 text-sm font-medium text-[var(--danger)]">
            {titleError}
          </p>
        )}

        <label htmlFor="task-brief" className="mt-4 block text-sm font-bold">
          详细说明 <span className="font-normal text-[var(--dim)]">（可选：背景、约束、期望产出）</span>
        </label>
        <textarea
          {...FIELDS.dispatchTask.brief}
          id="task-brief"
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          rows={3}
          placeholder="比如：预算 500 以内，周五前要，产出一页对比表"
          className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 text-base"
        />

        <div className="mt-5 flex flex-wrap items-end gap-x-6 gap-y-4">
          <fieldset>
            <legend className="text-sm font-bold">优先级</legend>
            <div className="mt-1.5 flex rounded-full bg-[var(--surface-2)] p-1" role="group" aria-label="优先级">
              {(Object.keys(PRIORITY_LABEL) as Priority[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={priority === p}
                  onClick={() => setPriority(p)}
                  className={`min-h-11 rounded-full px-5 text-sm font-bold ${
                    priority === p
                      ? "bg-[var(--accent)] text-[var(--on-accent)]"
                      : "text-[var(--dim)] hover:text-[var(--text)]"
                  }`}
                >
                  {PRIORITY_LABEL[p]}
                </button>
              ))}
            </div>
          </fieldset>

          <div>
            <label htmlFor="task-due" className="block text-sm font-bold">
              期望完成 <span className="font-normal text-[var(--dim)]">（可选）</span>
            </label>
            <input
              id="task-due"
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="mt-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-base"
            />
          </div>

          <button
            type="submit"
            disabled={dispatch.isPending}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-[var(--accent)] px-7 text-base font-bold text-[var(--on-accent)] disabled:opacity-60 sm:ml-auto sm:w-auto"
          >
            {dispatch.isPending ? (
              <>
                <LoaderCircle size={18} className="animate-spin" aria-hidden />
                调度员正在拆解分派…
              </>
            ) : (
              <>
                <Send size={18} aria-hidden />
                下发给调度员
              </>
            )}
          </button>
        </div>

        {notice && (
          <p role="status" className="mt-4 rounded-xl bg-[var(--accent-soft)] px-3.5 py-3 text-sm leading-relaxed">
            {notice}
          </p>
        )}
      </form>
    </div>
  );
}

type Filter = BoardFilter;


type RobotFilter = Department | "all";
const ROBOT_ORDER: Department[] = ["coordinator", "research", "content", "dev", "ops", "qa"];

function TaskBoard({
  tasks,
  subtasks,
  nowMs,
  initialFilter,
  initialRobot,
  onChanged,
  onDispatch,
}: {
  tasks: Task[];
  subtasks: Subtask[];
  nowMs: number;
  initialFilter: Filter;
  initialRobot: RobotFilter;
  onChanged: () => void;
  onDispatch: () => void;
}) {
  const [filter, setFilter] = useState<Filter>(initialFilter);
  const [robot, setRobot] = useState<RobotFilter>(initialRobot);
  const [showDone, setShowDone] = useState(false);
  const statusOrder: Record<Task["status"], number> = {
    blocked: 0, failed: 1, review: 2, in_progress: 3, waiting: 4, delivered: 5, cancelled: 6,
  };
  const priorityOrder: Record<Priority, number> = { high: 0, normal: 1, low: 2 };
  const taskById = new Map(tasks.map((t) => [t.id, t]));

  /* 每位机器人的实时计数：进行中 / 受阻 / 待验收，全部来自真实行。 */
  const robotCounts = (id: RobotFilter) => {
    if (id === "all") {
      return {
        doing: tasks.filter((t) => ["waiting", "in_progress"].includes(t.status)).length,
        blocked: tasks.filter((t) => taskAttention(t, nowMs) !== null).length,
        review: tasks.filter((t) => t.status === "review").length,
      };
    }
    if (id === "coordinator") {
      return {
        doing: tasks.filter((t) => ["waiting", "in_progress"].includes(t.status)).length,
        blocked: tasks.filter((t) => taskAttention(t, nowMs) !== null).length,
        review: tasks.filter((t) => t.status === "review").length,
      };
    }
    const mine = subtasks.filter((sub) => sub.department === id);
    return {
      doing: mine.filter((sub) => sub.status !== "done").length,
      blocked: mine.filter((sub) => {
        const parent = taskById.get(sub.taskId);
        return sub.status === "blocked" || (sub.status !== "done" && parent !== undefined && taskAttention(parent, nowMs) !== null);
      }).length,
      review: mine.filter((sub) => sub.status === "done" && taskById.get(sub.taskId)?.status === "review").length,
    };
  };

  const visibleTasks = tasks
    .filter((t) => {
      if (filter === "blocked") return taskAttention(t, nowMs) !== null;
      if (filter === "active") return ["waiting", "in_progress", "blocked", "failed"].includes(t.status);
      if (filter === "review") return t.status === "review";
      if (filter === "delivered") return t.status === "delivered";
      return true;
    })
    .sort((a, b) => {
      const attentionA = taskAttention(a, nowMs);
      const attentionB = taskAttention(b, nowMs);
      const rankA = attentionA?.needsDecision ? 0 : attentionA ? 1 : 2;
      const rankB = attentionB?.needsDecision ? 0 : attentionB ? 1 : 2;
      return (
        rankA - rankB ||
        (attentionB?.waitedSeconds ?? 0) - (attentionA?.waitedSeconds ?? 0) ||
        statusOrder[a.status] - statusOrder[b.status] ||
        priorityOrder[a.priority] - priorityOrder[b.priority] ||
        b.id - a.id
      );
    });

  const subOrder: Record<Subtask["status"], number> = { blocked: 0, in_progress: 1, pending: 2, done: 3 };
  const robotSubtasks =
    robot !== "all" && robot !== "coordinator"
      ? subtasks
          .filter((sub) => sub.department === robot)
          .filter((sub) => {
            const parent = taskById.get(sub.taskId);
            if (filter === "blocked")
              return sub.status === "blocked" || (parent ? taskAttention(parent, nowMs) !== null && sub.status !== "done" : false);
            if (filter === "active") return sub.status !== "done";
            if (filter === "review") return sub.status === "done" && parent?.status === "review";
            if (filter === "delivered") return sub.status === "done" && parent?.status === "delivered";
            return true;
          })
          .sort((a, b) => subOrder[a.status] - subOrder[b.status] || b.updatedAt.localeCompare(a.updatedAt))
      : [];

  const isDeptView = robot !== "all" && robot !== "coordinator";
  const filters: { id: Filter; label: string; count: number; danger?: boolean }[] = isDeptView
    ? [
        { id: "all", label: "全部", count: subtasks.filter((sub) => sub.department === robot).length },
        { id: "blocked", label: "⚠ 受阻", count: robotCounts(robot).blocked, danger: robotCounts(robot).blocked > 0 },
        { id: "active", label: "进行中", count: robotCounts(robot).doing },
        { id: "review", label: "待验收", count: robotCounts(robot).review },
        {
          id: "delivered", label: "已交付",
          count: subtasks.filter((sub) => sub.department === robot && sub.status === "done" && taskById.get(sub.taskId)?.status === "delivered").length,
        },
      ]
    : [
        { id: "all", label: "全部", count: tasks.length },
        { id: "blocked", label: "⚠ 受阻", count: robotCounts("all").blocked, danger: robotCounts("all").blocked > 0 },
        { id: "active", label: "进行中", count: tasks.filter((t) => ["waiting", "in_progress", "blocked", "failed"].includes(t.status)).length },
        { id: "review", label: "待验收", count: tasks.filter((t) => t.status === "review").length },
        { id: "delivered", label: "已交付", count: tasks.filter((t) => t.status === "delivered").length },
      ];

  const robotChips: { id: RobotFilter; name: string }[] = [
    { id: "all", name: "全部" },
    ...ROBOT_ORDER.map((id) => ({ id: id as RobotFilter, name: id === "coordinator" ? "调度" : DEPT_NAME[id] })),
  ];

  return (
    <div aria-label="任务看板">
      <p className="text-sm leading-relaxed text-[var(--dim)]">
        点哪位机器人就只看他的工作：他负责的子任务、状态和产出都在下面，可直接推进、批注、解阻和验收，不用再整条往下翻。
      </p>

      {/* 机器人分栏：头像 + 进行/受阻/待验徽标 */}
      <div className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-7" role="group" aria-label="按机器人筛选工作内容">
        {robotChips.map((chip) => {
          const c = robotCounts(chip.id);
          const selected = robot === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              aria-pressed={selected}
              aria-label={
                chip.id === "all"
                  ? `全部任务，进行中 ${c.doing}，受阻 ${c.blocked}，待验收 ${c.review}`
                  : `只看${chip.name}${chip.id === "coordinator" ? "" : ""}的工作，进行中 ${c.doing}，受阻 ${c.blocked}，待验收 ${c.review}`
              }
              onClick={() => { setRobot(chip.id); setShowDone(false); }}
              className={`flex min-h-11 flex-col items-center gap-0.5 rounded-2xl px-1 py-2 ${
                selected
                  ? "bg-[var(--accent)] text-[var(--on-accent)] shadow-md"
                  : "bg-[var(--surface)] shadow-[0_4px_16px_rgba(17,17,17,0.05)]"
              }`}
            >
              <span
                className="flex h-8 w-8 items-center justify-center rounded-full text-[13px] font-extrabold text-white"
                style={{
                  background:
                    chip.id === "all" ? "var(--accent)" : `var(--trade-${chip.id})`,
                  outline: selected ? "2px solid var(--on-accent)" : undefined,
                }}
                aria-hidden
              >
                {chip.id === "all" ? "全" : TRADE_GLYPH[chip.id]}
              </span>
              <span className="text-[13px] font-extrabold leading-none">
                {chip.name}
              </span>
              <span
                className={`flex flex-wrap justify-center gap-x-1 text-[10px] font-bold leading-tight tabular-nums ${
                  selected ? "opacity-95" : "text-[var(--dim)]"
                }`}
                aria-hidden
              >
                <span className="whitespace-nowrap">
                  进行{c.doing}·
                  <span className={!selected && c.blocked > 0 ? "text-[var(--danger)]" : undefined}>
                    阻{c.blocked}
                  </span>
                  ·验{c.review}
                </span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-3 flex gap-2 overflow-x-auto pb-1" role="group" aria-label="按状态筛选">
        {filters.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
            className={`min-h-11 shrink-0 whitespace-nowrap rounded-full px-3.5 text-sm font-bold tabular-nums ${
              filter === f.id
                ? f.danger
                  ? "bg-[var(--danger)] text-white"
                  : "bg-[var(--accent)] text-[var(--on-accent)]"
                : f.danger
                  ? "bg-[var(--danger-soft)] text-[var(--danger)] shadow-[0_4px_16px_rgba(17,17,17,0.05)]"
                  : "bg-[var(--surface)] text-[var(--dim)] shadow-[0_4px_16px_rgba(17,17,17,0.05)] hover:text-[var(--text)]"
            }`}
          >
            {f.label} {f.count}
          </button>
        ))}
      </div>

      <h3 className="mt-4 text-base font-extrabold" role="status">
        {robot === "all"
          ? "全部任务"
          : robot === "coordinator"
            ? "调度 的工作 · 拆解分派与盯进度"
            : `${DEPT_NAME[robot]}的工作 · ${robotSubtasks.length} 项`}
      </h3>

      {tasks.length === 0 ? (
        <div className={`${CARD} mt-3 px-4 py-12 text-center`}>
          <p className="text-5xl font-extrabold tabular-nums tracking-tight">0</p>
          <p className="mt-2 text-lg font-bold">公司刚开张，还没有任务</p>
          <p className="mx-auto mt-1.5 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
            下发第一件任务，调度员会拆解分派到各工种，点上面的机器人就能只看他的那份工作。
          </p>
          <button
            type="button"
            onClick={onDispatch}
            className="mt-5 inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--accent)] px-5 font-bold text-[var(--on-accent)]"
          >
            <Send size={16} aria-hidden /> 下发第一件任务
          </button>
        </div>
      ) : isDeptView ? (
        robotSubtasks.length === 0 ? (
          <p className={`${CARD} mt-3 px-4 py-10 text-center text-sm text-[var(--dim)]`}>
            {DEPT_NAME[robot]}在这个状态下暂时没有工作，换个状态或点其他机器人看看。
          </p>
        ) : (
          <>
            <ul className="mt-3 space-y-3">
              {(filter === "all" && !showDone
                ? robotSubtasks.filter(
                    (sub) => sub.status !== "done" || taskById.get(sub.taskId)?.status === "review",
                  )
                : robotSubtasks
              ).map((subtask) => (
                <DeptSubtaskRow
                  key={subtask.id}
                  nowMs={nowMs}
                  subtask={subtask}
                  task={taskById.get(subtask.taskId)}
                  allSubtasks={subtasks}
                  focusRobot={robot}
                  onChanged={onChanged}
                />
              ))}
            </ul>
            {filter === "all" &&
              robotSubtasks.some(
                (sub) => sub.status === "done" && taskById.get(sub.taskId)?.status !== "review",
              ) && (
                <button
                  type="button"
                  aria-expanded={showDone}
                  onClick={() => setShowDone((open) => !open)}
                  className="mt-3 flex min-h-11 w-full items-center justify-center gap-1 rounded-full bg-[var(--surface)] px-4 text-sm font-extrabold shadow-[0_4px_16px_rgba(17,17,17,0.05)]"
                >
                  {showDone
                    ? "收起已完成的工作"
                    : `展开已完成的工作（${robotSubtasks.filter((sub) => sub.status === "done" && taskById.get(sub.taskId)?.status !== "review").length} 项）`}
                  <ChevronDown
                    size={16}
                    aria-hidden
                    className={showDone ? "rotate-180 transition-transform" : "transition-transform"}
                  />
                </button>
              )}
          </>
        )
      ) : visibleTasks.length === 0 ? (
        <p className={`${CARD} mt-3 px-4 py-10 text-center text-sm text-[var(--dim)]`}>
          这个状态下暂时没有任务。
        </p>
      ) : (
        <ul className="mt-3 space-y-3">
          {visibleTasks.map((task) => (
            <TaskCard
              key={`${task.id}-${robot}`}
              nowMs={nowMs}
              task={task}
              subtasks={subtasks.filter((sub) => sub.taskId === task.id)}
              focusRobot={robot}
              onChanged={onChanged}
            />
          ))}
        </ul>
      )}
    </div>
  );
}


function TaskCard({
  task,
  subtasks,
  nowMs,
  focusRobot = "all",
  onChanged,
}: {
  task: Task;
  subtasks: Subtask[];
  nowMs: number;
  /** 当前选中的机器人：流程默认只展开他那组。 */
  focusRobot?: RobotFilter;
  onChanged: () => void;
}) {
  const [panel, setPanel] = useState<"none" | "feedback" | "note" | "delete">("none");
  const [feedback, setFeedback] = useState("");
  const [note, setNote] = useState("");
  const [resolveNote, setResolveNote] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const attention = taskAttention(task, nowMs);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(() => {
    const groups = ROBOT_ORDER.filter((id) => subtasks.some((sub) => sub.department === id));
    const initial =
      focusRobot !== "all" && groups.includes(focusRobot)
        ? focusRobot
        : (groups.find((id) =>
            subtasks.some((sub) => sub.department === id && sub.status !== "done"),
          ) ?? groups[0]);
    return initial ? { [initial]: true } : {};
  });

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : "操作失败，请重试。");
  const done = () => {
    setPanel("none");
    setFeedback("");
    setNote("");
    setError("");
    onChanged();
  };

  const accept = useMutation({
    mutationFn: () => api.acceptTask({ taskId: task.id }),
    onSuccess: done,
    onError: fail,
  });
  const redispatch = useMutation({
    mutationFn: (withFeedback: string) => api.redispatchTask({ taskId: task.id, feedback: withFeedback }),
    onSuccess: (result) => {
      if (!result.spawned) {
        setError(
          `重新调度未能启动：${result.spawnError ?? "未知原因"}。已标为受阻并安排自动重试，不会静默停滞。`,
        );
        onChanged();
        return;
      }
      done();
    },
    onError: fail,
  });
  const cancel = useMutation({
    mutationFn: () => api.cancelTask({ taskId: task.id }),
    onSuccess: done,
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: () => api.deleteTask({ taskId: task.id }),
    onSuccess: done,
    onError: fail,
  });
  const addNote = useMutation({
    mutationFn: () => api.addNote({ taskId: task.id, message: note.trim() }),
    onSuccess: done,
    onError: fail,
  });
  const updateSubtask = useMutation({
    mutationFn: (args: { subtaskId: number; status: Subtask["status"] }) => api.updateSubtask(args),
    onSuccess: onChanged,
    onError: fail,
  });
  const resolveBlocked = useMutation({
    mutationFn: (mode: "approve" | "redispatch" | "redo" | "cancel") =>
      api.resolveBlocked({ taskId: task.id, mode, note: resolveNote.trim() }),
    onSuccess: (result) => {
      setNotice(result.message);
      setResolveNote("");
      setError("");
      onChanged();
    },
    onError: fail,
  });

  const status = TASK_STATUS[task.status];
  const doneCount = subtasks.filter((s) => s.status === "done").length;
  const busy =
    accept.isPending ||
    redispatch.isPending ||
    cancel.isPending ||
    remove.isPending ||
    resolveBlocked.isPending;
  const resolveActions: {
    mode: "approve" | "redispatch" | "redo" | "cancel";
    label: string;
    consequence: string;
    className: string;
  }[] =
    task.status === "review"
      ? [
          {
            mode: "approve",
            label: "验收通过",
            consequence: "交付完成并归档，不再返工。",
            className: "bg-[var(--accent)] text-[var(--on-accent)]",
          },
          {
            mode: "redo",
            label: "退回重做",
            consequence: "全部子任务重置，旧交付不验收，从头执行。",
            className: "border border-[var(--danger)] text-[var(--danger)]",
          },
          {
            mode: "cancel",
            label: "取消任务",
            consequence: "停止推进并归档为已取消，不再重试。",
            className: "bg-[var(--surface-2)] text-[var(--dim)]",
          },
        ]
      : [
          {
            mode: "approve",
            label: task.status === "in_progress" ? "批准继续等待" : "批准继续",
            consequence:
              task.status === "in_progress"
                ? "不重复派发，先继续等原执行；再无进展会再次升级提醒。"
                : "按已批准方案立即续跑，适合只需负责人拍板的情况。",
            className: "bg-[var(--accent)] text-[var(--on-accent)]",
          },
          {
            mode: "redispatch",
            label: "重新调度",
            consequence: "保留已完成子任务，重置受阻部分并重新派发各工种。",
            className: "bg-[var(--text)] text-[var(--bg)]",
          },
          {
            mode: "redo",
            label: "退回重做",
            consequence: "全部子任务重置，旧交付不验收，从头执行。",
            className: "border border-[var(--danger)] text-[var(--danger)]",
          },
          {
            mode: "cancel",
            label: "取消任务",
            consequence: "停止推进并归档为已取消，不再自动重试。",
            className: "bg-[var(--surface-2)] text-[var(--dim)]",
          },
        ];

  return (
    <li
      className={`${CARD} p-4 sm:p-5 ${
        attention?.needsDecision ? "outline outline-2 outline-[var(--danger)]" : ""
      }`}
    >
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-bold leading-snug sm:text-lg">{task.title}</h3>
          <p className="mt-1 text-xs tabular-nums text-[var(--dim)]">
            #{task.id} · {formatTime(task.createdAt)} 下发 · 优先级{PRIORITY_LABEL[task.priority]}
            {task.dueDate ? ` · 期望 ${formatDue(task.dueDate)} 前` : ""}
            {subtasks.length > 0 ? ` · 子任务 ${doneCount}/${subtasks.length}` : ""}
          </p>
        </div>
        <span
          className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold ${status.className}`}
          aria-label={`状态：${status.label}`}
        >
          <span className={`mr-1.5 h-2 w-2 shrink-0 rounded-full ${status.dot}`} aria-hidden />
          {status.label}
        </span>
      </div>

      {attention && (
        <section
          role="alert"
          aria-label={`任务受阻，已等待 ${formatWaitSeconds(attention.waitedSeconds)}`}
          className={`mt-3 rounded-2xl border-2 px-3.5 py-3 ${
            attention.needsDecision
              ? "border-[var(--danger)] bg-[var(--danger-soft)]"
              : "border-[var(--warn)] bg-[var(--surface-2)]"
          }`}
        >
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-extrabold">
            <TriangleAlert size={18} aria-hidden className="shrink-0 text-[var(--danger)]" />
            {attention.autoRetry
              ? `自动重试中 · 已等 ${formatWaitSeconds(attention.waitedSeconds)}`
              : attention.kind === "review"
                ? `待验收已等 ${formatWaitSeconds(attention.waitedSeconds)} · 需要你决定`
                : attention.kind === "stalled"
                  ? `长时间无进展 · 已等 ${formatWaitSeconds(attention.waitedSeconds)}`
                  : `受阻 · 已等 ${formatWaitSeconds(attention.waitedSeconds)} · 需要你决定`}
            {task.escalationLevel > 0 && (
              <span className="rounded-full bg-[var(--danger)] px-2 py-0.5 text-xs font-extrabold text-white">
                升级第 {task.escalationLevel} 级
              </span>
            )}
            {task.retryCount > 0 && (
              <span className="rounded-full bg-[var(--surface)] px-2 py-0.5 text-xs font-bold tabular-nums">
                已自动重试 {task.retryCount} 次
              </span>
            )}
          </p>
          <p className="mt-1.5 line-clamp-4 whitespace-pre-wrap text-sm leading-relaxed">
            <span className="font-bold">卡在哪：</span>
            {attention.reason}
          </p>
          <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-sm leading-relaxed">
            <span className="font-bold">{attention.autoRetry ? "处理方式：" : "需要你决定："}</span>
            {attention.decision}
            {attention.autoRetry && task.nextRetryAt
              ? ` 下次重试约在 ${formatWaitSeconds(Math.max(0, (new Date(task.nextRetryAt).getTime() - nowMs) / 1000))}后。`
              : ""}
          </p>
          <label htmlFor={`resolve-note-${task.id}`} className="mt-3 block text-sm font-bold">
            解阻意见 <span className="font-normal text-[var(--dim)]">（可选，会随动作一起下发并记入记录）</span>
          </label>
          <input
            {...FIELDS.resolveBlocked.note}
            id={`resolve-note-${task.id}`}
            value={resolveNote}
            onChange={(e) => setResolveNote(e.target.value)}
            placeholder="比如：按方案 A 继续，预算放宽到 800"
            className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-base"
          />
          <div className="mt-3 grid gap-2 sm:grid-cols-2" role="group" aria-label="一键解阻动作">
            {resolveActions.map((action) => (
              <button
                key={action.mode}
                type="button"
                disabled={busy}
                onClick={() => resolveBlocked.mutate(action.mode)}
                aria-label={`${action.label}：${action.consequence}`}
                className={`min-h-11 rounded-2xl px-3.5 py-2.5 text-left disabled:opacity-60 ${action.className}`}
              >
                <span className="block text-sm font-extrabold">
                  {resolveBlocked.isPending ? "处理中…" : action.label}
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed opacity-85">
                  {action.consequence}
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {task.brief && <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[var(--dim)]">{tradeWording(task.brief)}</p>}
      {task.dispatchSummary && (
        <p className="mt-3 rounded-xl bg-[var(--surface-2)] px-3.5 py-2.5 text-sm leading-relaxed">
          <span className="font-bold">调度员调度：</span>
          {tradeWording(task.dispatchSummary)}
        </p>
      )}

      {subtasks.length > 0 && (
        <div className="mt-3 space-y-2">
          {ROBOT_ORDER.filter((deptId) => subtasks.some((sub) => sub.department === deptId)).map(
            (deptId) => {
              const group = subtasks.filter((sub) => sub.department === deptId);
              const groupDone = group.filter((sub) => sub.status === "done").length;
              const groupBlocked = group.some((sub) => sub.status === "blocked");
              const groupDoing = group.some((sub) => sub.status === "in_progress");
              const expanded = Boolean(expandedGroups[deptId]);
              return (
                <section
                  key={deptId}
                  className={`rounded-xl bg-[var(--bg)] ${groupBlocked ? "outline outline-2 outline-[var(--danger)]" : ""}`}
                  aria-label={`${DEPT_NAME[deptId]}流程 ${groupDone}/${group.length}`}
                >
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-label={`${expanded ? "收起" : "展开"}${DEPT_NAME[deptId]}的流程，共 ${group.length} 项，已完成 ${groupDone} 项${groupBlocked ? "，有受阻" : ""}`}
                    onClick={() =>
                      setExpandedGroups((prev) => ({ ...prev, [deptId]: !prev[deptId] }))
                    }
                    className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left"
                  >
                    <span
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold text-white"
                      style={{ background: `var(--trade-${deptId})` }}
                      aria-hidden
                    >
                      {TRADE_GLYPH[deptId]}
                    </span>
                    <span className="text-sm font-extrabold">{DEPT_NAME[deptId]}</span>
                    <span className="text-xs tabular-nums text-[var(--dim)]">
                      {groupDone}/{group.length} 完成
                    </span>
                    {groupBlocked ? (
                      <span className="rounded-full bg-[var(--danger)] px-2 py-0.5 text-[11px] font-extrabold text-white">
                        受阻
                      </span>
                    ) : groupDoing ? (
                      <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-extrabold text-[var(--accent)]">
                        执行中
                      </span>
                    ) : groupDone === group.length ? (
                      <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-[11px] font-bold text-[var(--dim)]">
                        已完成
                      </span>
                    ) : (
                      <span className="rounded-full bg-[var(--surface-2)] px-2 py-0.5 text-[11px] font-bold text-[var(--dim)]">
                        待开始
                      </span>
                    )}
                    <span className="ml-auto flex shrink-0 items-center gap-0.5 text-xs font-bold text-[var(--dim)]">
                      {expanded ? "收起" : "展开"}
                      <ChevronDown
                        size={16}
                        aria-hidden
                        className={expanded ? "rotate-180 transition-transform" : "transition-transform"}
                      />
                    </span>
                  </button>
                  {expanded && (
                    <ul className="space-y-2 px-3 pb-3">
                      {group.map((subtask) => (
                        <li key={subtask.id} className="rounded-lg bg-[var(--surface)] px-3 py-2.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`min-w-32 flex-1 text-sm font-medium ${subtask.status === "done" ? "text-[var(--dim)] line-through" : ""}`}
                            >
                              {tradeWording(subtask.title)}
                            </span>
                            <label className="sr-only" htmlFor={`subtask-${subtask.id}-status`}>
                              {DEPT_NAME[subtask.department]}子任务「{tradeWording(subtask.title)}」状态
                            </label>
                            <select
                              id={`subtask-${subtask.id}-status`}
                              value={subtask.status}
                              disabled={updateSubtask.isPending}
                              onChange={(e) =>
                                updateSubtask.mutate({
                                  subtaskId: subtask.id,
                                  status: e.target.value as Subtask["status"],
                                })
                              }
                              className="min-h-11 shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-sm font-medium"
                            >
                              {(Object.keys(SUBTASK_STATUS) as Subtask["status"][]).map((st) => (
                                <option key={st} value={st}>
                                  {SUBTASK_STATUS[st]}
                                </option>
                              ))}
                            </select>
                          </div>
                          <p className="mt-1 text-xs tabular-nums text-[var(--dim)]">
                            更新于 {formatTime(subtask.updatedAt)}
                          </p>
                          {subtask.instruction && (
                            <p className="mt-1.5 text-sm leading-relaxed text-[var(--dim)]">{tradeWording(subtask.instruction)}</p>
                          )}
                          {subtask.result && (
                            <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed">
                              <span className="font-bold">产出：</span>
                              {tradeWording(subtask.result)}
                            </p>
                          )}
                          {subtask.status === "blocked" && (
                            <p className="mt-1.5 text-sm font-semibold leading-relaxed text-[var(--danger)]">
                              ⚠ 受阻
                              {subtask.blockedSince
                                ? ` · 已等 ${formatWaitSeconds(Math.max(0, (nowMs - new Date(subtask.blockedSince).getTime()) / 1000))}`
                                : ""}
                              {subtask.blockedReason ? `：${tradeWording(subtask.blockedReason)}` : ""}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            },
          )}
        </div>
      )}

      {(task.deliverySummary || task.deliverables || task.retrospective) && (
        <div className={`mt-3 rounded-xl px-3.5 py-3 ${task.status === "review" || task.status === "delivered" ? "bg-[var(--accent-soft)]" : "bg-[var(--surface-2)]"}`}>
          {task.deliverySummary && (
            <p className="whitespace-pre-wrap text-sm leading-relaxed">
              <span className="font-bold">{task.status === "review" || task.status === "delivered" ? "交付摘要：" : "调度员汇报："}</span>
              {tradeWording(task.deliverySummary)}
            </p>
          )}
          {task.deliverables && (
            <div className="mt-2 text-sm leading-relaxed">
              <span className="font-bold">交付物：</span>
              <ul className="mt-1 space-y-1">
                {task.deliverables
                  .split("\n")
                  .map((line) => line.trim())
                  .filter(Boolean)
                  .map((line, i) => {
                    const url = line.match(/https?:\/\/\S+/)?.[0];
                    return (
                      <li key={i} className="break-all">
                        {url ? (
                          <>
                            {tradeWording(line.replace(url, "").trim())}{" "}
                            <a href={url} target="_blank" rel="noreferrer" className="font-semibold text-[var(--accent)] underline">
                              {url}
                            </a>
                          </>
                        ) : (
                          tradeWording(line)
                        )}
                      </li>
                    );
                  })}
              </ul>
            </div>
          )}
          {task.retrospective && (
            <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[var(--dim)]">
              <span className="font-bold text-[var(--text)]">复盘沉淀：</span>
              {tradeWording(task.retrospective)}
            </p>
          )}
        </div>
      )}

      {!attention && task.lastBlockedReason && (
        <p className="mt-3 rounded-xl bg-[var(--surface-2)] px-3.5 py-2.5 text-sm leading-relaxed text-[var(--dim)]">
          <span className="font-bold text-[var(--text)]">上次受阻：</span>
          {tradeWording(task.lastBlockedReason)}
          {task.lastBlockedSeconds !== null
            ? `（等了 ${formatWaitSeconds(task.lastBlockedSeconds)}）`
            : ""}
          {task.lastResolution ? ` · 解阻结果：${tradeWording(task.lastResolution)}` : ""}
          {task.retryCount > 0 ? ` · 自动重试 ${task.retryCount} 次` : ""}
        </p>
      )}

      {notice && (
        <p role="status" className="mt-3 rounded-xl bg-[var(--accent-soft)] px-3.5 py-2.5 text-sm font-semibold">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-[var(--danger)]">
          {error}
        </p>
      )}

      {panel === "feedback" && (
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            redispatch.mutate(feedback.trim());
          }}
        >
          <label htmlFor={`feedback-${task.id}`} className="text-sm font-bold">
            退回意见（调度员会按这个重新调度）
          </label>
          <textarea
            {...FIELDS.redispatchTask.feedback}
            id={`feedback-${task.id}`}
            value={feedback}
            onChange={(e) => setFeedback(e.target.value)}
            rows={2}
            placeholder="哪里不对、要改成什么样"
            className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 text-base"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="submit" disabled={busy} className="min-h-11 rounded-full bg-[var(--danger)] px-5 font-bold text-[var(--bg)] disabled:opacity-60">
              退回并重新调度
            </button>
            <button type="button" onClick={() => setPanel("none")} className="min-h-11 rounded-full bg-[var(--surface-2)] px-5 font-semibold">
              取消
            </button>
          </div>
        </form>
      )}

      {panel === "note" && (
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) addNote.mutate();
          }}
        >
          <label htmlFor={`note-${task.id}`} className="text-sm font-bold">
            负责人批注
          </label>
          <textarea
            {...FIELDS.addNote.message}
            id={`note-${task.id}`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder="补充要求、提醒或决定，会记进交付记录"
            className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 text-base"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="submit" disabled={addNote.isPending || !note.trim()} className="min-h-11 rounded-full bg-[var(--text)] px-5 font-bold text-[var(--bg)] disabled:opacity-60">
              记下批注
            </button>
            <button type="button" onClick={() => setPanel("none")} className="min-h-11 rounded-full bg-[var(--surface-2)] px-5 font-semibold">
              取消
            </button>
          </div>
        </form>
      )}

      {panel === "delete" && (
        <div className="mt-3 rounded-xl bg-[var(--danger-soft)] px-3.5 py-3" role="alert">
          <p className="text-sm font-medium">删除任务「{task.title}」？子任务一并删除，交付记录保留。</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => remove.mutate()} className="min-h-11 rounded-full bg-[var(--danger)] px-5 font-bold text-[var(--bg)] disabled:opacity-60">
              确认删除
            </button>
            <button type="button" onClick={() => setPanel("none")} className="min-h-11 rounded-full bg-[var(--surface)] px-5 font-semibold">
              不删了
            </button>
          </div>
        </div>
      )}

      {panel === "none" && (
        <div className="mt-4 flex flex-wrap gap-2">
          {task.status === "review" && !attention && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => accept.mutate()}
                className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--accent)] px-5 font-bold text-[var(--on-accent)] disabled:opacity-60"
              >
                <Check size={16} aria-hidden /> 验收通过
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => setPanel("feedback")}
                className="flex min-h-11 items-center gap-1.5 rounded-full border border-[var(--danger)] px-5 font-bold text-[var(--danger)] disabled:opacity-60"
              >
                <RotateCcw size={16} aria-hidden /> 退回重做
              </button>
            </>
          )}
          {(task.status === "waiting" || task.status === "failed") && !attention && (
            <button
              type="button"
              disabled={busy}
              onClick={() => redispatch.mutate("")}
              className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--accent)] px-5 font-bold text-[var(--on-accent)] disabled:opacity-60"
            >
              <RotateCcw size={16} aria-hidden /> 重新调度
            </button>
          )}
          {task.status === "in_progress" && !attention && (
            <button
              type="button"
              disabled={busy}
              onClick={() => accept.mutate()}
              className="flex min-h-11 items-center gap-1.5 rounded-full border border-[var(--accent)] px-5 font-bold text-[var(--accent)] disabled:opacity-60"
            >
              <Check size={16} aria-hidden /> 手动验收
            </button>
          )}
          <button
            type="button"
            onClick={() => setPanel("note")}
            className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 text-sm font-semibold text-[var(--dim)] hover:text-[var(--text)]"
          >
            <MessageSquarePlus size={16} aria-hidden /> 批注
          </button>
          {!["delivered", "cancelled"].includes(task.status) && !attention && (
            <button
              type="button"
              disabled={busy}
              onClick={() => cancel.mutate()}
              className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 text-sm font-semibold text-[var(--dim)] hover:text-[var(--text)] disabled:opacity-60"
            >
              <X size={16} aria-hidden /> 取消任务
            </button>
          )}
          <button
            type="button"
            onClick={() => setPanel("delete")}
            aria-label={`删除任务「${task.title}」`}
            className="ml-auto flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-[var(--dim)] hover:text-[var(--danger)]"
          >
            <Trash2 size={16} aria-hidden /> 删除
          </button>
        </div>
      )}
    </li>
  );
}

const LOG_KIND: Record<LogEntry["kind"], string> = {
  dispatch: "调度",
  progress: "进度",
  delivery: "交付",
  note: "批注",
  system: "系统",
  alert: "⚠ 预警",
  recovery: "✓ 恢复",
};

function DeliveryLog({ log, tasks }: { log: LogEntry[]; tasks: Task[] }) {
  const titleOf = (taskId: number | null) => tasks.find((t) => t.id === taskId)?.title;
  return (
    <div aria-label="交付记录">
      {log.length === 0 ? (
        <p className={`${CARD} mt-4 px-4 py-10 text-center text-sm text-[var(--dim)]`}>
          还没有记录。下发任务后，调度、进度、受阻预警、解阻恢复和交付都会记在这里。
        </p>
      ) : (
        <ol className={`${CARD} mt-4 px-4 py-2 sm:px-5`}>
          {log.map((entry) => (
            <li key={entry.id} className="border-b border-[var(--border)] py-3.5 last:border-b-0">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs tabular-nums text-[var(--dim)]">
                <span className="font-mono">{formatTime(entry.createdAt)}</span>
                <span
                  className={`rounded-full px-2 py-0.5 font-bold ${
                    entry.kind === "alert"
                      ? "bg-[var(--danger)] text-white"
                      : entry.kind === "delivery" || entry.kind === "recovery"
                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "bg-[var(--surface-2)] text-[var(--dim)]"
                  }`}
                >
                  {LOG_KIND[entry.kind]}
                </span>
                {entry.department && (
                  <span className="flex items-center gap-1.5 font-bold text-[var(--text)]">
                    <span
                      className="h-2.5 w-2.5 rounded-[3px]"
                      style={{ background: `var(--trade-${entry.department})` }}
                      aria-hidden
                    />
                    {DEPT_NAME[entry.department]}
                  </span>
                )}
                {entry.taskId !== null && titleOf(entry.taskId) && <span>「{titleOf(entry.taskId)}」</span>}
              </p>
              <p
                className={`mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed ${
                  entry.kind === "alert" ? "font-semibold text-[var(--danger)]" : ""
                }`}
              >
                {tradeWording(entry.message)}
              </p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/* Archive cabinet: delivered work, retrospectives, then the full log. */
function ArchivePanel({ log, tasks }: { log: LogEntry[]; tasks: Task[] }) {
  const archived = tasks.filter(
    (t) =>
      t.status === "delivered" ||
      t.status === "review" ||
      t.retrospective ||
      t.lastBlockedReason,
  );
  return (
    <div>
      <p className="text-sm leading-relaxed text-[var(--dim)]">
        已交付的成果、复盘沉淀和受阻/解阻历史都归档在这里，下面的记录按时间记下调度、进度、预警、恢复、交付和你的批注。
      </p>
      {archived.length === 0 ? (
        <div className={`${CARD} mt-4 px-4 py-10 text-center`}>
          <p className="text-4xl font-extrabold tabular-nums tracking-tight">0</p>
          <p className="mt-2 font-bold">档案柜还是空的</p>
          <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
            任务交付并验收后，交付摘要、交付物和复盘沉淀会出现在这里。
          </p>
        </div>
      ) : (
        <ul className="mt-4 space-y-3" aria-label="已归档交付与复盘">
          {archived.map((task) => (
            <li key={task.id} className={`${CARD} p-4`}>
              <p className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 font-bold leading-snug">{task.title}</span>
                <span
                  className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-bold ${TASK_STATUS[task.status].className}`}
                >
                  {TASK_STATUS[task.status].label}
                </span>
              </p>
              {task.deliverySummary && (
                <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">
                  <span className="font-bold">交付摘要：</span>
                  {tradeWording(task.deliverySummary)}
                </p>
              )}
              {task.deliverables && (
                <p className="mt-1.5 whitespace-pre-wrap break-all text-sm leading-relaxed text-[var(--dim)]">
                  <span className="font-bold text-[var(--text)]">交付物：</span>
                  {tradeWording(task.deliverables)}
                </p>
              )}
              {task.retrospective && (
                <p className="mt-2 rounded-xl bg-[var(--accent-soft)] px-3 py-2.5 text-sm leading-relaxed">
                  <span className="font-bold">复盘沉淀：</span>
                  {tradeWording(task.retrospective)}
                </p>
              )}
              {task.lastBlockedReason && (
                <p className="mt-2 rounded-xl bg-[var(--surface-2)] px-3 py-2.5 text-sm leading-relaxed text-[var(--dim)]">
                  <span className="font-bold text-[var(--text)]">受阻历史：</span>
                  {tradeWording(task.lastBlockedReason)}
                  {task.lastBlockedSeconds !== null
                    ? `（等了 ${formatWaitSeconds(task.lastBlockedSeconds)}）`
                    : ""}
                  {task.lastResolution
                    ? ` · 解阻结果：${tradeWording(task.lastResolution)}`
                    : ""}
                  {task.retryCount > 0 ? ` · 自动重试 ${task.retryCount} 次` : ""}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      <h3 className="mt-6 flex items-center gap-2 text-base font-extrabold">
        <History size={18} aria-hidden /> 交付记录
      </h3>
      <div className="mt-3">
        <DeliveryLog log={log} tasks={tasks} />
      </div>
    </div>
  );
}

/* Trade workstation: duty, live counts, its subtasks with status
 * controls, and boss notes on the parent task. */
function DeptPanel({
  nowMs,
  deptId,
  info,
  activity,
  tasks,
  subtasks,
  onChanged,
  onDispatch,
  onSummon,
  onOpenBoard,
}: {
  nowMs: number;
  deptId: Department;
  info: StudioDept | undefined;
  /** 3D 场景上报的实时动态（听令路上/开会中/干活中…）。 */
  activity: string | undefined;
  tasks: Task[];
  subtasks: Subtask[];
  onChanged: () => void;
  onDispatch: () => void;
  onSummon: () => void;
  onOpenBoard: () => void;
}) {
  const dept = DEPARTMENTS.find((d) => d.id === deptId);
  const order: Record<Subtask["status"], number> = { blocked: 0, in_progress: 1, pending: 2, done: 3 };
  const mine = subtasks
    .filter((subtask) => subtask.department === deptId)
    .sort((a, b) => order[a.status] - order[b.status] || b.id - a.id);
  const current = mine.filter((subtask) => subtask.status !== "done").length;

  return (
    <div>
      <div className={`${CARD} p-4`}>
        <div className="flex items-center gap-3">
          {dept && <IconSquare icon={dept.icon} color={`var(--trade-${deptId})`} size={48} />}
          <div className="min-w-0 flex-1">
            <p className="font-extrabold leading-snug">
              {DEPT_NAME[deptId]}
              {info && (
                <span className="ml-2 text-sm font-medium text-[var(--dim)]">
                  {info.lead} · {info.floor}
                </span>
              )}
            </p>
            <p className="mt-0.5 text-sm leading-relaxed text-[var(--dim)]">{dept?.duty ?? info?.duty}</p>
          </div>
          {info && (
            <span
              className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold ${
                info.blocked
                  ? "bg-[var(--danger)] text-white"
                  : info.busy
                    ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                    : "bg-[var(--surface-2)] text-[var(--dim)]"
              }`}
            >
              <span
                className={`mr-1.5 h-2 w-2 shrink-0 rounded-full ${
info.blocked ? "bg-white animate-pulse" : info.busy ? "bg-[var(--accent)] animate-pulse" : "bg-[var(--dim)]"
                }`}
                aria-hidden
              />
              {info.statusLabel}
            </span>
          )}
        </div>
        <dl className="mt-3 grid grid-cols-4 divide-x divide-[var(--border)] rounded-xl bg-[var(--bg)] py-3 text-center">
          {[
            { value: current, label: "当前任务" },
            { value: info?.queued ?? 0, label: "排队中" },
            { value: info?.blockedCount ?? 0, label: "受阻" },
            { value: info?.done ?? 0, label: "累计完成" },
          ].map((stat) => (
            <div key={stat.label} className="px-1">
              <dd className="text-2xl font-extrabold leading-none tabular-nums">{stat.value}</dd>
              <dt className="mt-1 text-xs font-medium text-[var(--dim)]">{stat.label}</dt>
            </div>
          ))}
        </dl>
        {info?.doingTitle && (
          <p className="mt-3 text-sm">
            正在做：<span className="font-semibold">{tradeWording(info.doingTitle)}</span>
          </p>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <p className="flex min-h-11 flex-1 items-center gap-1.5 rounded-full bg-[var(--bg)] px-3.5 text-sm font-semibold" role="status">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${info?.blocked ? "bg-[var(--danger)]" : info?.busy ? "bg-[var(--accent)]" : "bg-[var(--dim)]"}`}
              aria-hidden
            />
            实时动态：{activity ?? info?.statusLabel ?? "待命"}
          </p>
          <button
            type="button"
            onClick={onSummon}
            aria-label={`叫${DEPT_NAME[deptId]}到调度台听令派单`}
            className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--accent)] px-5 text-sm font-bold text-[var(--on-accent)]"
          >
            <Send size={16} aria-hidden /> 叫他听令派单
          </button>
          <button
            type="button"
            onClick={onOpenBoard}
            aria-label={`查看${DEPT_NAME[deptId]}的工作看板，只显示他的工作内容`}
            className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-5 text-sm font-bold"
          >
            <ClipboardList size={16} aria-hidden /> 看他的工作看板
          </button>
        </div>
      </div>

      <h3 className="mt-5 text-base font-extrabold">本工种子任务</h3>
      {mine.length === 0 ? (
        <div className={`${CARD} mt-3 px-4 py-10 text-center`}>
          <p className="font-bold">暂无子任务，待命中</p>
          <p className="mx-auto mt-1 max-w-sm text-sm leading-relaxed text-[var(--dim)]">
            下发任务后，调度员会把属于{DEPT_NAME[deptId]}的部分派到这里。
          </p>
          <button
            type="button"
            onClick={onDispatch}
            className="mt-4 inline-flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--accent)] px-5 font-bold text-[var(--on-accent)]"
          >
            <Send size={16} aria-hidden /> 下发任务给调度员
          </button>
        </div>
      ) : (
        <ul className="mt-3 space-y-3">
          {mine.map((subtask) => (
            <DeptSubtaskRow
              key={subtask.id}
              nowMs={nowMs}
              subtask={subtask}
              task={tasks.find((t) => t.id === subtask.taskId)}
              allSubtasks={subtasks}
              focusRobot={deptId}
              onChanged={onChanged}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function DeptSubtaskRow({
  nowMs,
  subtask,
  task,
  allSubtasks,
  focusRobot,
  onChanged,
}: {
  nowMs: number;
  subtask: Subtask;
  task: Task | undefined;
  /** 所属任务的全部子任务（展开处理时按工种分组折叠显示）。 */
  allSubtasks?: Subtask[];
  focusRobot?: RobotFilter;
  onChanged: () => void;
}) {
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [parentOpen, setParentOpen] = useState(false);
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : "操作失败，请重试。");
  const attention = task ? taskAttention(task, nowMs) : null;

  const updateSubtask = useMutation({
    mutationFn: (status: Subtask["status"]) => api.updateSubtask({ subtaskId: subtask.id, status }),
    onSuccess: onChanged,
    onError: fail,
  });
  const addNote = useMutation({
    mutationFn: () => api.addNote({ taskId: subtask.taskId, message: note.trim() }),
    onSuccess: () => {
      setNote("");
      setNoteOpen(false);
      setError("");
      onChanged();
    },
    onError: fail,
  });

  return (
    <li
      className={`${CARD} p-4 ${
        subtask.status === "blocked" || attention?.needsDecision
          ? "outline outline-2 outline-[var(--danger)]"
          : ""
      }`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-extrabold text-white"
          style={{ background: `var(--trade-${subtask.department})` }}
          aria-hidden
        >
          {TRADE_GLYPH[subtask.department]}
        </span>
        <span
          className={`min-w-32 flex-1 font-bold leading-snug ${
            subtask.status === "done" ? "text-[var(--dim)] line-through" : ""
          }`}
        >
          {tradeWording(subtask.title)}
        </span>
        <span
          className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-extrabold ${
            subtask.status === "blocked"
              ? "bg-[var(--danger)] text-white"
              : subtask.status === "in_progress"
                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                : subtask.status === "done"
                  ? "bg-[var(--accent)] text-[var(--on-accent)]"
                  : "bg-[var(--surface-2)] text-[var(--dim)]"
          }`}
        >
          {SUBTASK_STATUS[subtask.status]}
        </span>
      </div>
      {task && (
        <p className="mt-1.5 text-xs tabular-nums text-[var(--dim)]">
          所属任务 #{task.id}「{task.title}」· {TASK_STATUS[task.status].label} · 优先级
          {PRIORITY_LABEL[task.priority]}
          {task.dueDate ? ` · 期望 ${formatDue(task.dueDate)} 前` : ""} · 更新于{" "}
          {formatTime(subtask.updatedAt)}
        </p>
      )}
      {subtask.instruction && (
        <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]">{tradeWording(subtask.instruction)}</p>
      )}
      {subtask.result && (
        <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">
          <span className="font-bold">产出：</span>
          {tradeWording(subtask.result)}
        </p>
      )}
      {subtask.status === "blocked" && (
        <p className="mt-2 rounded-xl bg-[var(--danger-soft)] px-3 py-2.5 text-sm font-semibold leading-relaxed text-[var(--danger)]">
          ⚠ 受阻
          {subtask.blockedSince
            ? ` · 已等 ${formatWaitSeconds(Math.max(0, (nowMs - new Date(subtask.blockedSince).getTime()) / 1000))}`
            : ""}
          {subtask.blockedReason ? `：${tradeWording(subtask.blockedReason)}` : ""}
          {task?.decisionNeeded ? ` ${tradeWording(task.decisionNeeded)}` : ""}
        </p>
      )}
      {attention && subtask.status !== "blocked" && (
        <p className="mt-2 rounded-xl bg-[var(--danger-soft)] px-3 py-2.5 text-sm font-semibold leading-relaxed text-[var(--danger)]">
          ⚠ 所属任务{attention.kind === "review" ? "待验收" : "受阻"} · 已等{" "}
          {formatWaitSeconds(attention.waitedSeconds)}：{attention.reason}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm font-medium text-[var(--danger)]">
          {error}
        </p>
      )}

      {/* 直接处理：推进状态 / 批注 / 展开所属任务解阻验收 */}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {subtask.status === "pending" && (
          <button
            type="button"
            disabled={updateSubtask.isPending}
            onClick={() => updateSubtask.mutate("in_progress")}
            aria-label={`开始执行「${tradeWording(subtask.title)}」`}
            className="min-h-11 rounded-full bg-[var(--accent)] px-4 text-sm font-bold text-[var(--on-accent)] disabled:opacity-60"
          >
            开始执行
          </button>
        )}
        {subtask.status === "in_progress" && (
          <button
            type="button"
            disabled={updateSubtask.isPending}
            onClick={() => updateSubtask.mutate("done")}
            aria-label={`标记「${tradeWording(subtask.title)}」已完成`}
            className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--accent)] px-4 text-sm font-bold text-[var(--on-accent)] disabled:opacity-60"
          >
            <Check size={16} aria-hidden /> 标记完成
          </button>
        )}
        {subtask.status === "blocked" && (
          <button
            type="button"
            disabled={updateSubtask.isPending}
            onClick={() => updateSubtask.mutate("in_progress")}
            aria-label={`解除「${tradeWording(subtask.title)}」的受阻并继续执行`}
            className="min-h-11 rounded-full bg-[var(--accent)] px-4 text-sm font-bold text-[var(--on-accent)] disabled:opacity-60"
          >
            解阻继续
          </button>
        )}
        <label className="sr-only" htmlFor={`dept-subtask-${subtask.id}-status`}>
          子任务「{tradeWording(subtask.title)}」状态
        </label>
        <select
          id={`dept-subtask-${subtask.id}-status`}
          value={subtask.status}
          disabled={updateSubtask.isPending}
          onChange={(e) => updateSubtask.mutate(e.target.value as Subtask["status"])}
          className="min-h-11 shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 text-sm font-medium"
        >
          {(Object.keys(SUBTASK_STATUS) as Subtask["status"][]).map((status) => (
            <option key={status} value={status}>
              {SUBTASK_STATUS[status]}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => setNoteOpen((open) => !open)}
          aria-expanded={noteOpen}
          className="flex min-h-11 items-center gap-1.5 rounded-full bg-[var(--surface-2)] px-4 text-sm font-semibold text-[var(--dim)] hover:text-[var(--text)]"
        >
          <MessageSquarePlus size={16} aria-hidden /> 批注
        </button>
        {task && (
          <button
            type="button"
            onClick={() => setParentOpen((open) => !open)}
            aria-expanded={parentOpen}
            aria-label={`${parentOpen ? "收起" : "展开"}所属任务「${task.title}」，可解阻、验收、退回`}
            className={`ml-auto flex min-h-11 items-center gap-1 rounded-full px-4 text-sm font-extrabold ${
              attention?.needsDecision || task.status === "review"
                ? "bg-[var(--danger)] text-white"
                : "bg-[var(--surface-2)]"
            }`}
          >
            {attention?.needsDecision
              ? "处理所属任务 · 需决定"
              : task.status === "review"
                ? "处理所属任务 · 待验收"
                : "所属任务详情"}
            <ChevronDown
              size={16}
              aria-hidden
              className={parentOpen ? "rotate-180 transition-transform" : "transition-transform"}
            />
          </button>
        )}
      </div>

      {noteOpen && (
        <form
          className="mt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim()) addNote.mutate();
          }}
        >
          <label htmlFor={`dept-note-${subtask.id}`} className="text-sm font-bold">
            负责人批注（记到所属任务）
          </label>
          <textarea
            {...FIELDS.addNote.message}
            id={`dept-note-${subtask.id}`}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            placeholder="补充要求、提醒或决定"
            className="mt-1.5 w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-3 text-base"
          />
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={addNote.isPending || !note.trim()}
              className="min-h-11 rounded-full bg-[var(--text)] px-5 font-bold text-[var(--bg)] disabled:opacity-60"
            >
              记下批注
            </button>
            <button
              type="button"
              onClick={() => setNoteOpen(false)}
              className="min-h-11 rounded-full bg-[var(--surface-2)] px-5 font-semibold"
            >
              取消
            </button>
          </div>
        </form>
      )}

      {parentOpen && task && (
        <ul className="mt-3">
          <TaskCard
            nowMs={nowMs}
            task={task}
            subtasks={(allSubtasks ?? []).filter((sub) => sub.taskId === task.id)}
            focusRobot={focusRobot ?? subtask.department}
            onChanged={onChanged}
          />
        </ul>
      )}
    </li>
  );
}
