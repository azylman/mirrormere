import { Banner } from '@azylman/aerial-ui/banner';
import { Icon } from '@azylman/aerial-ui/icon';
import { IconBadge } from '@azylman/aerial-ui/icon-badge';
import { Text } from '@azylman/aerial-ui/text';
import { useWidget } from '../../store/hooks';
import type { WidgetComponentProps } from '../registry';
import { formatTime } from '../format';

/**
 * Native React widget component for chat-log voice history and conversation transcripts.
 * Ports widgets/chat-log/views/widget.html.
 */
export function ChatLogWidget({ id }: WidgetComponentProps) {
  const entry = useWidget(id);
  const config = entry.meta?.config;
  const data = entry.data as Record<string, unknown> | undefined;

  const rawSession = data?.session ?? data?.Session;
  const session =
    typeof rawSession === 'string' && rawSession.trim() !== ''
      ? rawSession.trim()
      : undefined;

  const rawTitle = config?.title ?? config?.Title;
  const title =
    typeof rawTitle === 'string' && rawTitle.trim() !== ''
      ? rawTitle.trim()
      : undefined;

  const sessionDisplay = session || title || 'Chat';

  const rawUpdatedAt =
    data?.updated_at ?? data?.updatedAt ?? data?.UpdatedAt;
  const updatedAt =
    rawUpdatedAt !== undefined && rawUpdatedAt !== null && String(rawUpdatedAt).trim() !== ''
      ? String(rawUpdatedAt).trim()
      : '';
  const formattedUpdated = updatedAt
    ? (formatTime('15:04', updatedAt) || updatedAt)
    : null;

  const isError = entry.state === 'error';

  const rawMessages = Array.isArray(data?.messages)
    ? data.messages
    : Array.isArray(data?.Messages)
      ? data.Messages
      : [];

  return (
    <div className="widget-chat-log flex flex-col flex-1 min-h-0 min-w-0 w-full h-full overflow-hidden text-ink">
      {isError && (
        <Banner tone="danger" role="alert" icon={<Icon name="warning" size={16} className="error-icon" />} className="widget-error-banner mb-1.5 shrink-0">
          Widget Error
        </Banner>
      )}

      {rawMessages.length > 0 ? (
        <>
          <div className="chat-log-header flex items-baseline justify-between gap-2 min-w-0 pb-1 border-b-2 border-ink mb-1.5 shrink-0">
            <Text as="span" size="lg" weight="bold" truncate className="chat-log-session">{sessionDisplay}</Text>
            {formattedUpdated ? (
              <Text as="span" size="base" mono tabular className="chat-log-updated shrink-0">{formattedUpdated}</Text>
            ) : null}
          </div>
          <div role="log" aria-label={sessionDisplay} className="chat-log-messages flex flex-col justify-end gap-2 flex-1 min-h-0 min-w-0 overflow-hidden overscroll-contain">
            {rawMessages.map((item, i) => {
              if (!item || typeof item !== 'object') return null;
              const m = item as Record<string, unknown>;
              const role = String(m.role ?? m.Role ?? '').toLowerCase();
              const rawAuthor = m.author ?? m.Author;
              const author =
                typeof rawAuthor === 'string' && rawAuthor.trim() !== ''
                  ? rawAuthor.trim()
                  : undefined;
              const authorDisplay = author || (role === 'human' ? 'human' : 'agent');

              const rawTs = m.ts ?? m.timestamp ?? m.Timestamp ?? m.time;
              const ts =
                rawTs !== undefined && rawTs !== null && String(rawTs).trim() !== ''
                  ? String(rawTs).trim()
                  : '';
              const formattedTs = ts ? (formatTime('15:04', ts) || ts) : null;

              const text = String(m.text ?? m.Text ?? '');
              const itemKey = String(
                m.id ?? m.ID ?? `${ts || i}:${role}:${authorDisplay}:${text.slice(0, 32)}`,
              );
              const isHuman = role === 'human';

              return (
                <div
                  key={itemKey}
                  className={`chat-log-message shrink-0 min-w-0 pl-2 ${isHuman ? 'chat-log-human border-l-4 border-solid border-ink' : 'chat-log-agent border-l-2 border-dotted border-ink'}`}
                >
                  <div className="chat-log-meta flex flex-wrap items-baseline gap-x-1 min-w-0">
                    <Text as="span" size="base" weight="bold" truncate className="chat-log-author max-w-full">{authorDisplay}</Text>
                    {formattedTs ? (
                      <Text as="span" size="base" weight="normal" mono tabular className="chat-log-ts shrink-0"> {formattedTs}</Text>
                    ) : null}
                  </div>
                  <Text as="div" size="lg" weight={isHuman ? 'semibold' : 'normal'} className="chat-log-text break-words">{text}</Text>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div className="chat-log-empty flex flex-col items-center justify-center h-full gap-2">
          <IconBadge tone="neutral" size="sm" aria-hidden="true">
            <Icon name="chat" size={16} />
          </IconBadge>
          <Text as="span" size="lg" tone="muted">No messages yet</Text>
        </div>
      )}
    </div>
  );
}
