import { Badge, type BadgeTone } from '@azylman/aerial-ui/badge';
import { StatusDot as AerialStatusDot, type StatusDotTone } from '@azylman/aerial-ui/status-dot';
import { useSystem } from '../store/hooks';

export function SystemStatusDot() {
  const system = useSystem();

  let statusClass = 'status-ok';
  let tone: BadgeTone & StatusDotTone = 'ok';
  let title = 'System Status: Healthy';
  let visible = false;

  if (!system.online) {
    statusClass = 'status-error';
    tone = 'danger';
    title = 'System Status: Offline';
    visible = true;
  } else if (system.configStatus === 'error') {
    statusClass = 'status-degraded';
    tone = 'warn';
    title = `Configuration Degraded: ${system.configError || 'Error'}`;
    visible = true;
  }

  return (
    <div
      className={`header-status items-center${visible ? ' flex' : ' hidden'}`}
      id="header-status"
      role="status"
      aria-live="polite"
      aria-label={title}
    >
      <Badge
        tone={tone}
        className="status-jewel"
        title={title}
      >
        <AerialStatusDot
          className={`status-dot ${statusClass}`}
          id="system-status-dot"
          tone={tone}
          title={title}
        />
      </Badge>
    </div>
  );
}
