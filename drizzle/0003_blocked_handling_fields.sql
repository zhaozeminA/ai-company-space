ALTER TABLE tasks ADD COLUMN blocked_reason TEXT;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN blocked_since INTEGER;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN decision_needed TEXT;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN next_retry_at INTEGER;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN last_progress_at INTEGER;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN escalation_level INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN last_blocked_reason TEXT;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN last_blocked_seconds INTEGER;
--> statement-breakpoint
ALTER TABLE tasks ADD COLUMN last_resolution TEXT;
--> statement-breakpoint
ALTER TABLE subtasks ADD COLUMN blocked_reason TEXT;
--> statement-breakpoint
ALTER TABLE subtasks ADD COLUMN blocked_since INTEGER;
--> statement-breakpoint
UPDATE tasks SET last_progress_at = updated_at WHERE last_progress_at IS NULL;
--> statement-breakpoint
UPDATE tasks SET blocked_since = updated_at, blocked_reason = COALESCE(blocked_reason, delivery_summary), decision_needed = COALESCE(decision_needed, '需要负责人决定：批准继续、重新调度、退回重做，或取消任务。') WHERE status IN ('blocked', 'failed') AND blocked_since IS NULL;
--> statement-breakpoint
UPDATE tasks SET status = 'blocked', blocked_since = updated_at, blocked_reason = COALESCE(blocked_reason, delivery_summary, '子任务受阻，等待负责人决定。'), decision_needed = COALESCE(decision_needed, '需要负责人决定：批准继续、重新调度、退回重做，或取消任务。') WHERE status = 'waiting' AND EXISTS (SELECT 1 FROM subtasks WHERE subtasks.task_id = tasks.id AND subtasks.status = 'blocked');
