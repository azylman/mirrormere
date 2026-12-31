import { useSystem } from '../store/hooks';

export function StatusDot() {
  const system = useSystem();

  let statusClass = 'status-ok';
  let title = 'System Status: Healthy';
  let visible = false;

  if (!system.online) {
    statusClass = 'status-error';
    title = 'System Status: Offline';
    visible = true;
  } else if (system.configStatus === 'error') {
    statusClass = 'status-degraded';
    title = `Configuration Degraded: ${system.configError || 'Error'}`;
    visible = true;
  }

  return (
    <div className="header-status flex items-center" id="header-status" style={{ display: visible ? '' : 'none' }}>
      <div
        className={`status-jewel flex size-9 items-center justify-center rounded-full border-[1.5px] shadow-glass-sm transition-[background-color,border-color] duration-200 ease-out motion-reduce:transition-none${statusClass === 'status-degraded' ? ' border-warn-border bg-warn-soft' : statusClass === 'status-error' ? ' border-danger-border bg-danger-soft' : ' border-glass-hairline bg-surface'}`}
        title={title}
      >
        <span
          className={`status-dot ${statusClass} size-[11px] rounded-full transition-[background-color] duration-200 ease-out motion-reduce:transition-none${statusClass === 'status-degraded' ? ' bg-warn' : statusClass === 'status-error' ? ' bg-danger' : ' bg-ok'}`}
          id="system-status-dot"
          title={title}
        />
      </div>
    </div>
  );
}
