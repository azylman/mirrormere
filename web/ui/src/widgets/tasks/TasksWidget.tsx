import { Badge } from '@azylman/aerial-ui/badge';
import { Banner } from '@azylman/aerial-ui/banner';
import { Card } from '@azylman/aerial-ui/card';
import { Heading } from '@azylman/aerial-ui/heading';
import { Icon } from '@azylman/aerial-ui/icon';
import { IconBadge } from '@azylman/aerial-ui/icon-badge';
import { Spinner } from '@azylman/aerial-ui/spinner';
import { Text } from '@azylman/aerial-ui/text';
import { useEffect, useRef, useState } from 'react';
import { useWidget } from '../../store/hooks';
import type { WidgetComponentProps } from '../registry';
import { tasksStats } from '../format';

export const TASK_UNDO_GRACE_MS = 3500;

interface TaskItemRecord {
  id?: string | number;
  ID?: string | number;
  list_id?: string | number;
  ListID?: string | number;
  listId?: string | number;
  title?: string;
  Title?: string;
  done?: boolean;
  Done?: boolean;
  section?: string;
  Section?: string;
  assignee?: string;
  Assignee?: string;
  due_date?: string;
  DueDate?: string;
  due?: string;
  Due?: string;
  [key: string]: unknown;
}

interface EffectiveTaskItem extends TaskItemRecord {
  itemId: string;
  done: boolean;
  isCompleting: boolean;
  isPendingUndo?: boolean;
}

function resolveCustomTitle(
  config?: Record<string, unknown>,
  data?: Record<string, unknown>,
): string {
  const candidates: unknown[] = [
    config?.list_name,
    config?.ListName,
    (config?.todoist as Record<string, unknown> | undefined)?.project_name,
    config?.name,
    config?.title,
    (data?.list as Record<string, unknown> | undefined)?.name,
    (data?.List as Record<string, unknown> | undefined)?.Name,
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim() !== '') {
      return c.trim();
    }
  }
  return '';
}

function extractRawItems(data?: Record<string, unknown>): TaskItemRecord[] {
  if (!data) return [];
  const listObj = (data.list ?? data.List) as Record<string, unknown> | undefined;
  const candidate = data.items ?? data.Items ?? listObj?.items ?? listObj?.Items;
  return Array.isArray(candidate) ? (candidate as TaskItemRecord[]) : [];
}

function buildEffectiveItems(
  rawItems: TaskItemRecord[],
  optimisticDone: Record<string, boolean>,
  inFlight: Record<string, boolean>,
  pendingUndo: Record<string, boolean>,
): EffectiveTaskItem[] {
  return rawItems.map((item, idx) => {
    const itemId = String(item.id ?? item.ID ?? `item-${idx}`);
    const isPendingUndo = Boolean(pendingUndo[itemId]);
    const serverDone = Boolean(item.done ?? item.Done);
    const isDone = Boolean(optimisticDone[itemId]) || isPendingUndo || serverDone;
    const isCompleting = Boolean(inFlight[itemId]) || isPendingUndo;
    return {
      ...item,
      itemId,
      done: isDone,
      isCompleting,
      isPendingUndo,
    };
  });
}

function renderTasksHeader(title: string, stats?: { remaining: number; total: number }) {
  return (
    <div className="tasks-header flex items-center justify-between gap-2 min-w-0 pb-3 border-b border-border mb-3.5">
      <div className="tasks-header-left flex items-center gap-2.5 min-w-0">
        <div className="tasks-icon-box flex items-center justify-center shrink-0 bg-transparent text-ok" aria-hidden="true">
          <Icon name="check" size={15} />
        </div>
        <Heading as="span" size="lg" truncate className="tasks-title">{title}</Heading>
      </div>
      {stats && (
        <Badge tone="neutral" className="tasks-progress tasks-summary shrink-0">
          {stats.remaining === 0 && stats.total > 0 ? 'All done' : `${stats.remaining} left`}
          <Icon name="sparkle" size={9} className="tasks-sparkle-icon" />
        </Badge>
      )}
    </div>
  );
}

function renderTasksEmptyState() {
  return (
    <div className="tasks-empty flex flex-col items-center justify-center h-full text-center gap-1 p-3">
      <IconBadge tone="ok" size="md" className="tasks-empty-icon mb-1" aria-hidden="true">
        <Icon name="check-circle" size={18} />
      </IconBadge>
      <Text as="span" size="base" weight="bold" className="empty-title">All tasks completed!</Text>
      <Text as="span" size="sm" weight="semibold" tone="muted" className="empty-subtitle mt-1">Time to put your feet up</Text>
    </div>
  );
}

interface TaskRowProps {
  item: EffectiveTaskItem;
  defaultListId: string;
  onItemClick: (itemId: string, listId: string, currentDone: boolean) => void;
}

function formatTaskAriaLabel(title: string, isDone: boolean, isPendingUndo: boolean): string {
  const statusSuffix = isPendingUndo ? ', Tap to undo' : isDone ? ', Completed' : '';
  if (title) return `${title}${statusSuffix}`;
  if (isPendingUndo) return 'Tap to undo';
  return isDone ? 'Completed task' : 'Task';
}

function TaskRow({ item, defaultListId, onItemClick }: TaskRowProps) {
  const itemId = item.itemId;
  const listId = String(
    item.list_id ??
      item.ListID ??
      item.listId ??
      defaultListId,
  );
  const isDone = item.done;
  const isCompleting = item.isCompleting;
  const isPendingUndo = Boolean(item.isPendingUndo);
  const title = (item.title ?? item.Title ?? '');
  const section = item.section ?? item.Section;
  const assignee = item.assignee ?? item.Assignee;
  const dueDate = item.due_date ?? item.DueDate ?? item.due ?? item.Due;
  const hasTags = Boolean(section || assignee || dueDate);

  const isNonUndoCompleting = isCompleting && !isPendingUndo;
  const isDisabled = !isPendingUndo && (isCompleting || isDone);

  const opacityClass = isPendingUndo ? ' opacity-80' : '';
  const stateClass = isDone
    ? 'task-item-done'
    : 'task-item-active';
  const completingClass = isPendingUndo
    ? ' completing pending-undo pointer-events-auto'
    : isNonUndoCompleting
      ? ' completing'
      : '';
  const ariaLabel = formatTaskAriaLabel(title, isDone, isPendingUndo);

  return (
    <Card
      key={itemId}
      variant={isDone ? 'recessed' : 'default'}
      padding="none"
      interactive={!isDisabled}
      render={
        <button
          type="button"
          disabled={isDisabled}
          aria-busy={isNonUndoCompleting || undefined}
          onClick={() => { onItemClick(itemId, listId, isDone); }}
        />
      }
      className={`task-item w-full select-none ${stateClass}${completingClass}`}
      aria-label={ariaLabel}
      data-item-id={itemId}
      data-task-id={itemId}
      data-list-id={listId}
      data-completing={isCompleting ? 'true' : undefined}
      data-pending-undo={isPendingUndo ? 'true' : undefined}
    >
      <div className={`flex w-full min-w-0 min-h-11 items-center gap-2.5 px-2.5 py-2${opacityClass}`}>
        <div className="task-check-glyph flex items-center justify-center shrink-0">
          {isDone ? (
            <IconBadge tone="ok" size="sm" className="task-checkbox-done" aria-hidden="true">
              <Icon name="check" size={11} />
            </IconBadge>
          ) : (
            <IconBadge tone="accent" size="sm" className="task-checkbox-ring" aria-hidden="true" />
          )}
        </div>
        <div className="task-body flex flex-col overflow-hidden flex-1 min-w-0 gap-0.5">
          <span className={isDone ? 'min-w-0 truncate line-through' : 'min-w-0 truncate'}>
            <Text as="span" size="sm" weight="bold" tone={isDone ? 'muted' : 'default'} truncate className="task-title">
              {title}
            </Text>
          </span>
          {hasTags && (
            <div className="task-tags flex flex-wrap gap-1.5 items-center mt-0.5 min-w-0">
              {section ? (
                <Text as="span" size="xs" weight="bold" tone="accent" truncate className="task-tag-section max-w-full">#{section}</Text>
              ) : null}
              {assignee ? (
                <Text as="span" size="xs" weight="bold" tone="muted" truncate className="task-tag-assignee max-w-full">@{assignee}</Text>
              ) : null}
              {dueDate ? (
                <Badge tone="danger" className="task-tag-due max-w-full truncate">
                  {dueDate}
                </Badge>
              ) : null}
            </div>
          )}
        </div>
        {isPendingUndo && (
          <Badge tone="accent" className="task-undo-badge ml-auto shrink-0" aria-hidden="true">
            Undo
          </Badge>
        )}
      </div>
    </Card>
  );
}

interface TaskGroupSectionProps {
  items: EffectiveTaskItem[];
  defaultListId: string;
  onItemClick: (itemId: string, listId: string, currentDone: boolean) => void;
}

function TaskGroupSection({ items, defaultListId, onItemClick }: TaskGroupSectionProps) {
  return (
    <div className="tasks-items-container flex flex-col flex-1 min-h-0 overflow-y-auto gap-1.5 touch-pan-y overscroll-contain">
      <div className="tasks-list flex flex-col gap-1.5 overscroll-contain">
        {items.map((item) => (
          <TaskRow
            key={item.itemId}
            item={item}
            defaultListId={defaultListId}
            onItemClick={onItemClick}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * Native React widget component for task checklists.
 * Ports widgets/tasks/views/widget.html.
 */
export function TasksWidget({ id }: WidgetComponentProps) {
  const entry = useWidget(id);
  const config = entry.meta?.config;
  const data = entry.data as Record<string, unknown> | undefined;
  const isError = entry.state === 'error';

  const isHydrated = Boolean(
    data && ('items' in data || 'Items' in data || 'list' in data || 'List' in data),
  );

  const customTitle = resolveCustomTitle(config, data);
  const rawItems = extractRawItems(data);

  const [inFlight, setInFlight] = useState<Record<string, boolean>>({});
  const [optimisticDone, setOptimisticDone] = useState<Record<string, boolean>>({});
  const [pendingUndo, setPendingUndo] = useState<Record<string, boolean>>({});
  const pendingTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [prevSnapshot, setPrevSnapshot] = useState({ data, timestamp: entry.timestamp });

  useEffect(() => {
    return () => {
      for (const timer of Object.values(pendingTimersRef.current)) {
        clearTimeout(timer);
      }
      pendingTimersRef.current = {};
    };
  }, []);

  if (entry.timestamp !== prevSnapshot.timestamp || data !== prevSnapshot.data) {
    setPrevSnapshot({ data, timestamp: entry.timestamp });
    if (Object.keys(optimisticDone).length > 0) {
      let changed = false;
      const next = { ...optimisticDone };
      for (const itemId of Object.keys(optimisticDone)) {
        const item = rawItems.find((it) => String(it.id ?? it.ID ?? '') === itemId);
        const serverDone = item ? Boolean(item.done ?? item.Done) : false;
        if (serverDone || (!inFlight[itemId] && !pendingUndo[itemId])) {
          delete next[itemId];
          changed = true;
        }
      }
      if (changed) {
        setOptimisticDone(next);
      }
    }
  }

  const effectiveItems = buildEffectiveItems(rawItems, optimisticDone, inFlight, pendingUndo);
  const stats = tasksStats(effectiveItems);

  const defaultListId = String(
    (data?.list as Record<string, unknown> | undefined)?.id ??
      (data?.List as Record<string, unknown> | undefined)?.ID ??
      id,
  );

  const handleItemClick = (itemId: string, listId: string, currentDone: boolean) => {
    if (pendingTimersRef.current[itemId] !== undefined || pendingUndo[itemId]) {
      if (pendingTimersRef.current[itemId] !== undefined) {
        clearTimeout(pendingTimersRef.current[itemId]);
        delete pendingTimersRef.current[itemId];
      }
      setPendingUndo((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
      setOptimisticDone((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
      return;
    }

    if (currentDone || optimisticDone[itemId] || inFlight[itemId]) return;

    setPendingUndo((prev) => ({ ...prev, [itemId]: true }));
    setOptimisticDone((prev) => ({ ...prev, [itemId]: true }));

    pendingTimersRef.current[itemId] = setTimeout(() => {
      void (async () => {
      delete pendingTimersRef.current[itemId];
      setPendingUndo((prev) => {
        const next = { ...prev };
        delete next[itemId];
        return next;
      });
      setInFlight((prev) => ({ ...prev, [itemId]: true }));

      try {
        const resp = await fetch(
          `api/lists/${encodeURIComponent(listId)}/items/${encodeURIComponent(itemId)}/complete`,
          {
            method: 'POST',
            headers: { Accept: 'application/json' },
          },
        );
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        setInFlight((prev) => {
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
      } catch {
        setInFlight((prev) => {
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
        setOptimisticDone((prev) => {
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
      }
      })();
    }, TASK_UNDO_GRACE_MS);
  };

  return (
    <div className="widget-tasks flex flex-col flex-1 min-h-0 min-w-0 w-full h-full">
      {isError && (
        <Banner tone="danger" role="alert" icon={<Icon name="warning" size={16} className="error-icon" />} className="widget-error-banner mb-1.5 shrink-0">
          Widget Error
        </Banner>
      )}

      {!isHydrated ? (
        <>
          {customTitle ? renderTasksHeader(customTitle) : null}
          <div role="status" className="tasks-loading flex items-center justify-center gap-2 h-full">
            <Spinner size="sm" aria-hidden="true" />
            <Text as="span" size="sm" weight="semibold" tone="muted">Loading checklist...</Text>
          </div>
        </>
      ) : (
        <>
          {renderTasksHeader(customTitle || 'Tasks', stats)}

          {effectiveItems.length === 0 ? (
            renderTasksEmptyState()
          ) : (
            <TaskGroupSection
              items={effectiveItems}
              defaultListId={defaultListId}
              onItemClick={handleItemClick}
            />
          )}
        </>
      )}
    </div>
  );
}
