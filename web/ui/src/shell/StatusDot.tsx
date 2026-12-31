import { Badge, type BadgeTone } from '@azylman/aerial-ui/badge';
import { StatusDot as AerialStatusDot, type StatusDotTone } from '@azylman/aerial-ui/status-dot';
import { useSystem } from '../store/hooks';

export function StatusDot() {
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
    <div className="header-status flex items-center" id="header-status" style={{ display: visible ? '' : 'none' }}>
      <Badge
        tone={tone}
        size="md"
        className="status-jewel"
        title={title}
      >
        <AerialStatusDot
          className={`status-dot ${statusClass}`}
          id="system-status-dot"
          tone={tone}
          size="md"
          title={title}
        />
      </Badge>
    </div>
  );
}
