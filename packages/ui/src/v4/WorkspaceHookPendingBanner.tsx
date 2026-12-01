import { memo, useCallback, useState, useSyncExternalStore } from "react";
import type { WorkspaceMcpAdmissionSnapshotState } from "@zcode/shared/zcode-protocol-v4";
import { getWorkspaceKey } from "@/lib/workspaceKey.js";
import {
  TID_V4_WORKSPACE_MCP_PENDING_TRIGGER,
  TID_V4_WORKSPACE_MCP_PENDING_POPOVER,
  TID_V4_WORKSPACE_MCP_PENDING_UNREAD,
  TID_V4_WORKSPACE_MCP_PENDING_REVIEW,
  TID_V4_WORKSPACE_MCP_PENDING_DISMISS,
  TID_V4_WORKSPACE_HOOK_PENDING_POPOVER,
  TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER,
  TID_V4_WORKSPACE_HOOK_PENDING_UNREAD,
  TID_V4_WORKSPACE_HOOK_PENDING_DISMISS,
  TID_V4_WORKSPACE_HOOK_PENDING_REVIEW,
  TID_V4_WORKSPACE_MCP_PENDING_BANNER,
  TID_V4_WORKSPACE_MCP_PENDING_DISMISS,
  TID_V4_WORKSPACE_MCP_PENDING_REVIEW,
} from "@zcode/shared";
import { useZCodeIntl } from "@/i18n/IntlProvider.js";
import {
  setPendingSettingsPluginIntent,
  setPendingSettingsSectionIntent,
} from "@/lib/settingsNavigation.js";
import { logger } from "@/logger.js";
import { runUserAction } from "@/lib/userActionTelemetry.js";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import {
  findWorkspaceHookCommandBinding,
  useWorkspaceHookReviewStore,
  type WorkspaceHookCommandBinding,
} from "@/store/workspaceHookReviewStore.js";
import { sendWorkspaceHookCommand } from "@/settings/workspaceHookReviewCommands.js";

// 已读和忽略只属于 renderer 展示状态，不能改写 Runtime admission 或 Trust。
// 使用同一订阅源，避免同一会话多 pane 的图标显示互相矛盾。
type ReminderState = "read" | "dismissed";
const reminderStates = new Map<string, ReminderState>();
const reminderListeners = new Set<() => void>();
const subscribeReminder = (listener: () => void) => {
  reminderListeners.add(listener);
  return () => {
    reminderListeners.delete(listener);
  };
};
function setReminderState(key: string, state: ReminderState): void {
  reminderStates.set(key, state);
  reminderListeners.forEach((listener) => listener());
}

const workspaceHookPendingDismissStore = new WorkspaceHookPendingDismissStore();

/**
 * MCP 待信任提示的 dismiss 记录：与 Hooks 同一套「不落盘、按 bundle 幂等」语义。
 * 拆成独立实例，避免两个门禁共用 key 空间互相压掉提示。
 */
const workspaceMcpPendingDismissStore = new WorkspaceHookPendingDismissStore();

interface WorkspaceHookAdmissionInfo {
  pendingCount: number;
  bundleDigest: string;
  workspaceIdentity?: string;
}

export interface WorkspaceHookPendingIndicatorProps {
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  admission: WorkspaceHookAdmissionInfo | null;
}

/** composer 权限右侧的待审核提醒；审核动作继续复用原 command binding。 */
export const WorkspaceHookPendingIndicator = memo(function WorkspaceHookPendingIndicator({
  sessionId,
  workspacePath,
  workspaceIdentity,
  admission,
}: WorkspaceHookPendingIndicatorProps) {
  const { intl } = useZCodeIntl();
  const openSettingsTab = useOptionalTabStore((state) => state.openSettingsTab);
  const commandBindings = useWorkspaceHookReviewStore((state) => state.commandBindings);
  const [open, setOpen] = useState(false);
  const reminderKey = JSON.stringify([sessionId, admission?.bundleDigest]);
  const reminderState = useSyncExternalStore(subscribeReminder, () =>
    reminderStates.get(reminderKey),
  );
  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) setReminderState(reminderKey, "read");
  };

  const handleReview = useCallback(() => {
    setOpen(false);
    // 两行式打开设置页：设置 intent 再 open tab（仿 V4ComposerToolbar 的 handleOpenModelProviderSettings）
    setPendingSettingsSectionIntent("hooks");
    openSettingsTab?.();

    // 通过 command binding 发送 requestWorkspaceHookReview 命令。
    // 该通道正是为无 pending review interaction 时保留命令通道而设。
    const binding = findWorkspaceHookCommandBinding(
      commandBindings,
      workspacePath,
      workspaceIdentity,
    );
    if (binding && admission) {
      const payload = {
        sessionId,
        workspaceIdentity: admission.workspaceIdentity ?? workspaceIdentity ?? workspacePath,
        bundleDigest: admission.bundleDigest,
      };
      void sendWorkspaceHookCommand(
        binding as Pick<WorkspaceHookCommandBinding, "sendCommand" | "onCommandSettled">,
        sessionId,
        "requestWorkspaceHookReview",
        payload,
      ).catch((error) => {
        // 命令发送失败不阻断导航（容错）——用户已到达设置页，可手动操作。
        logger.warn("[workspace-hook-pending] requestWorkspaceHookReview 发送失败", {
          sessionId,
          bundleDigest: admission.bundleDigest,
          error,
        });
      });
    }
  }, [admission, commandBindings, openSettingsTab, sessionId, workspaceIdentity, workspacePath]);

  const handleDismiss = useCallback(() => {
    if (admission) {
      runUserAction({
        input: { featureId: "conversation.blocking.hook", action: "dismiss", trigger: "button" },
        operation: () => {
          setOpen(false);
          setReminderState(reminderKey, "dismissed");
        },
        completed: { resultSource: "local_commit" },
        failureStage: "hook_dismiss",
      });
    }
  }, [admission, reminderKey]);

  if (!admission || admission.pendingCount <= 0 || reminderState === "dismissed") {
    return null;
  }
  const message = intl.formatMessage(
    { id: "chat.workspaceHookPending.message" },
    { count: admission.pendingCount },
  );

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          data-testid={TID_V4_WORKSPACE_HOOK_PENDING_TRIGGER}
          aria-label={intl.formatMessage({ id: "chat.workspaceHookPending.label" })}
          aria-description={message}
          className="relative text-foreground-subtle"
        >
          <Anchor className="size-4" />
          {!reminderState ? (
            <span
              data-testid={TID_V4_WORKSPACE_HOOK_PENDING_UNREAD}
              aria-hidden="true"
              className="pointer-events-none absolute right-0.5 top-0.5 size-1.5 rounded-full bg-brand"
            />
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        collisionPadding={12}
        data-testid={TID_V4_WORKSPACE_HOOK_PENDING_POPOVER}
        aria-label={intl.formatMessage({ id: "chat.workspaceHookPending.label" })}
        className="w-80 max-w-[calc(100vw-24px)] gap-3 border-popover-border p-3"
      >
        <p className="text-ui-sm text-foreground">{message}</p>
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            data-testid={TID_V4_WORKSPACE_HOOK_PENDING_DISMISS}
            className="rounded-lg text-foreground-subtle"
            onClick={handleDismiss}
          >
            {intl.formatMessage({ id: "chat.workspaceHookPending.dismiss" })}
          </Button>
          <Button
            type="button"
            data-testid={TID_V4_WORKSPACE_HOOK_PENDING_REVIEW}
            className="rounded-lg"
            onClick={handleReview}
          >
            {intl.formatMessage({ id: "chat.workspaceHookPending.review" })}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
});

export const WorkspaceMcpPendingIndicator = memo(function WorkspaceMcpPendingIndicator({
  sessionId,
  workspacePath,
  workspaceIdentity,
  admission,
}: {
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  admission: WorkspaceMcpAdmissionSnapshotState;
}) {
  const { intl } = useZCodeIntl();
  const openSettingsTab = useOptionalTabStore((state) => state.openSettingsTab);
  const [open, setOpen] = useState(false);
  const workspaceKey = getWorkspaceKey(workspacePath, workspaceIdentity);
  // MCP 与 Hook 共用 renderer 订阅机制；类型和工作区参与 key，避免已读/忽略互相覆盖。
  const reminderKey = JSON.stringify(["mcp", workspaceKey, sessionId, admission.bundleDigest]);
  const reminderState = useSyncExternalStore(subscribeReminder, () =>
    reminderStates.get(reminderKey),
  );
  if (
    admission.pendingCount <= 0 ||
    (admission.workspaceIdentity && admission.workspaceIdentity !== workspaceKey) ||
    reminderState === "dismissed"
  )
    return null;
  const message = intl.formatMessage(
    { id: "chat.workspaceMcpPending.message" },
    { count: admission.pendingCount },
  );

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) setReminderState(reminderKey, "read");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-md"
          data-testid={TID_V4_WORKSPACE_MCP_PENDING_TRIGGER}
          aria-label={intl.formatMessage({ id: "chat.workspaceMcpPending.label" })}
          aria-description={message}
          className="relative text-foreground-subtle"
        >
          <Cable className="size-4" />
          {!reminderState ? (
            <span
              data-testid={TID_V4_WORKSPACE_MCP_PENDING_UNREAD}
              aria-hidden="true"
              className="pointer-events-none absolute right-0.5 top-0.5 size-1.5 rounded-full bg-brand"
            />
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        collisionPadding={12}
        data-testid={TID_V4_WORKSPACE_MCP_PENDING_POPOVER}
        aria-label={intl.formatMessage({ id: "chat.workspaceMcpPending.label" })}
        className="w-80 max-w-[calc(100vw-24px)] gap-3 border-popover-border p-3"
      >
        <p className="text-ui-sm text-foreground">{message}</p>
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            data-testid={TID_V4_WORKSPACE_MCP_PENDING_DISMISS}
            className="rounded-lg text-foreground-subtle"
            onClick={() => {
              setOpen(false);
              setReminderState(reminderKey, "dismissed");
              logger.info("[workspace-mcp-pending] dismissed", { sessionId, workspaceKey });
            }}
          >
            {intl.formatMessage({ id: "chat.workspaceMcpPending.dismiss" })}
          </Button>
          <Button
            type="button"
            data-testid={TID_V4_WORKSPACE_MCP_PENDING_REVIEW}
            className="rounded-lg"
            disabled={!openSettingsTab}
            onClick={() => {
              setOpen(false);
              // 导航固定到当前工作区，不能沿用设置页上一次查看的其它目标。
              setPendingSettingsPluginIntent("mcps", { scopeKey: workspaceKey });
              openSettingsTab?.();
              logger.info("[workspace-mcp-pending] open settings", { sessionId, workspaceKey });
            }}
          >
            {intl.formatMessage({ id: "chat.workspaceMcpPending.review" })}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
});

interface WorkspaceMcpAdmissionInfo {
  pendingCount: number;
  bundleDigest: string;
  workspaceIdentity?: string;
}

/**
 * 工作区 MCP 软门禁提示条（chat.workspaceMcpPending.*）。
 *
 * 数据源是 v4 快照/增量里的 workspaceMcpAdmission：project 作用域的 MCP 声明在用户信任前不会被
 * CLI 加载，所以这里必须给出「去审核」入口，否则该作用域的 MCP 对用户永久不可用。
 * [去审核] 打开设置页 MCP 分区并把作用域钉到当前工作区；[忽略] 只压住这一次 bundle 的提示，
 * 待审核集合变化（bundleDigest 变）后重新出现。
 */
export const WorkspaceMcpPendingBanner = memo(function WorkspaceMcpPendingBanner({
  sessionId,
  workspacePath,
  workspaceIdentity,
  admission,
}: {
  sessionId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  admission: WorkspaceMcpAdmissionInfo | null;
}) {
  const { intl } = useZCodeIntl();
  const openSettingsTab = useOptionalTabStore((state) => state.openSettingsTab);
  const [, setDismissRevision] = useState(0);

  const handleReview = useCallback(() => {
    // 与 Hooks 同一两行式导航：先写 intent 再开 tab，作用域固定到当前工作区，
    // 不能沿用设置页上一次查看的其它目标。
    setPendingSettingsPluginIntent("mcps", {
      scopeKey: workspaceIdentity?.trim() || workspacePath,
    });
    openSettingsTab?.();
  }, [openSettingsTab, workspaceIdentity, workspacePath]);

  const handleDismiss = useCallback(() => {
    if (!admission) return;
    workspaceMcpPendingDismissStore.dismiss(sessionId, admission.bundleDigest);
    // 模块级 Set 的写入不属于 React 状态，memo 组件不会自行重渲染。
    setDismissRevision((revision) => revision + 1);
  }, [admission, sessionId]);

  if (!admission || admission.pendingCount <= 0) {
    return null;
  }
  if (workspaceMcpPendingDismissStore.isDismissed(sessionId, admission.bundleDigest)) {
    return null;
  }

  return (
    <div
      role="status"
      data-testid={TID_V4_WORKSPACE_MCP_PENDING_BANNER}
      className="mb-3 flex w-full shrink-0 flex-wrap items-center gap-2 rounded-xl border border-warning/40 bg-warning/5 px-3 py-2 text-ui-base text-foreground backdrop-blur-md"
    >
      <p className="min-w-0 flex-1">
        {intl.formatMessage(
          { id: "chat.workspaceMcpPending.message" },
          { count: admission.pendingCount },
        )}
      </p>
      <button
        type="button"
        data-testid={TID_V4_WORKSPACE_MCP_PENDING_REVIEW}
        className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-primary-foreground hover:bg-primary/80"
        onClick={handleReview}
      >
        {intl.formatMessage({ id: "chat.workspaceMcpPending.review" })}
      </button>
      <button
        type="button"
        data-testid={TID_V4_WORKSPACE_MCP_PENDING_DISMISS}
        className="shrink-0 rounded-md px-2 py-1 text-foreground-subtle hover:bg-hover"
        onClick={handleDismiss}
      >
        {intl.formatMessage({ id: "chat.workspaceMcpPending.dismiss" })}
      </button>
    </div>
  );
});
