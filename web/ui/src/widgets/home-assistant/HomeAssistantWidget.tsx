import { Button } from '@azylman/aerial-ui/button';
import { IconButton } from '@azylman/aerial-ui/icon-button';
import { memo, useCallback, useMemo, useState } from 'react';
import { useWidget } from '../../store/hooks';
import type { WidgetComponentProps } from '../registry';
import {
  applyOptimisticUpdate,
  dispatchWidgetAction,
  formatStateLabel,
  getBinaryLabel,
  getDomain,
  getDomainIcon,
  getEntityName,
} from './homeAssistantTypes';
import type {
  ActionPayload,
  Ctx,
  EntityState,
  HomeAssistantSnapshot,
  LovelaceCard,
} from './homeAssistantTypes';

export {
  applyOptimisticUpdate,
  dispatchWidgetAction,
  formatStateLabel,
  getBinaryLabel,
  getDomain,
  getDomainIcon,
  getEntityName,
};

const HA_HIT = "before:content-[''] before:absolute before:top-1/2 before:left-1/2 before:-translate-x-1/2 before:-translate-y-1/2";
const HA_HIT_48 = `${HA_HIT} before:w-12 before:h-12`;
const HA_HIT_FULL = `${HA_HIT} before:w-full before:h-full before:min-w-12 before:min-h-12`;
const HA_CARD = 'ha-card bg-glass-card border border-glass-hairline rounded-xl p-3 box-border';
const HA_BTN = `ha-btn relative min-w-12 min-h-8 h-auto px-3 py-[0.35rem] text-[0.8rem] rounded-full border border-border bg-surface-elevated text-ink cursor-pointer touch-manipulation active:scale-[0.96] ${HA_HIT_FULL}`;
const HA_BTN_SUB = `ha-btn-sub relative min-w-12 min-h-8 h-auto px-[0.4rem] py-[0.2rem] text-[0.7rem] rounded-full border border-border bg-glass-inset text-ink-muted cursor-pointer ${HA_HIT_FULL}`;
const HA_BTN_ICON = `${HA_BTN} ha-btn-icon w-auto h-auto px-2 py-[0.35rem] text-[0.85rem]`;
const HA_BTN_ON = 'is-on bg-accent-soft border-accent/60 text-accent';
const HA_SUB_ON = 'active bg-accent-soft border-accent/50 text-accent';

export const HomeAssistantWidget = memo(function HomeAssistantWidget({ id }: WidgetComponentProps) {
  const entry = useWidget(id);
  const data = entry.data as HomeAssistantSnapshot | undefined;
  const isError = entry.state === 'error';
  const [overrides, setOverrides] = useState<Record<string, EntityState>>({});
  const [prevData, setPrevData] = useState(data);
  const [inFlight, setInFlight] = useState<Record<string, boolean>>({});
  const [actionError, setActionError] = useState<string | null>(null);
  const [cameraTimestamps, setCameraTimestamps] = useState<Record<string, number>>({});

  if (data !== prevData) {
    setPrevData(data);
    setOverrides({});
  }

  const entities = useMemo(() => ({ ...(data?.entities || {}), ...overrides }), [data?.entities, overrides]);

  const sendAction = useCallback(async (payload: ActionPayload) => {
    const entId = payload.entity_id;
    if (entId) {
      setInFlight((prev) => ({ ...prev, [entId]: true }));
    }
    setActionError(null);
    const entity = entId ? entities[entId] : undefined;
    if (entId && entity) {
      setOverrides((prev) => ({ ...prev, [entId]: applyOptimisticUpdate(entity, payload.domain, payload.service, payload.service_data) }));
    }
    try {
      await dispatchWidgetAction(id, payload);
    } catch (err) {
      if (entId) {
        setOverrides((prev) => {
          const next = { ...prev };
          delete next[entId];
          return next;
        });
      }
      setActionError(err instanceof Error ? err.message : 'Action failed');
    } finally {
      if (entId) {
        setInFlight((prev) => {
          const next = { ...prev };
          delete next[entId];
          return next;
        });
      }
    }
  }, [id, entities]);

  const refreshCamera = useCallback((entityId: string) => {
    setCameraTimestamps((prev) => ({ ...prev, [entityId]: Date.now() }));
  }, []);

  const title = data?.title || data?.view?.title || 'Home Assistant';
  const cardsToRender = useMemo(() => {
    if (data?.cards?.length) return data.cards;
    if (data?.view?.cards?.length) return data.view.cards;
    if (Object.keys(entities).length > 0) {
      return Object.keys(entities).map((entId) => {
        const d = getDomain(entId);
        const t = d === 'climate' ? 'thermostat' : d === 'camera' ? 'picture-entity' : d === 'scene' || d === 'script' ? 'button' : 'tile';
        return { type: t, entity: entId };
      });
    }
    return [];
  }, [data?.cards, data?.view?.cards, entities]);

  if (isError) {
    return (
      <div className="widget-home-assistant widget-ha-error flex flex-col items-center justify-center h-full w-full p-8 box-border text-center text-ink overflow-hidden" data-widget-type="home-assistant">
        <div className="ha-error-message text-danger text-[0.95rem]">Unable to load Home Assistant dashboard.</div>
      </div>
    );
  }

  if (!data || (!data.cards && !data.view && Object.keys(entities).length === 0)) {
    return (
      <div className="widget-home-assistant widget-ha-loading flex flex-col items-center justify-center h-full w-full p-8 box-border text-center text-ink overflow-hidden" data-widget-type="home-assistant">
        <div className="ha-loading-spinner text-ink-muted text-[0.95rem]">Loading Home Assistant...</div>
      </div>
    );
  }

  const ctx: Ctx = { entities, inFlight, sendAction, refreshCamera, cameraTimestamps };
  const hasSections = Boolean(data.view?.sections && data.view.sections.length > 0);

  return (
    <div className="widget-home-assistant flex flex-col h-full w-full p-4 box-border text-ink overflow-hidden" data-widget-type="home-assistant" data-widget-id={id}>
      <header className="ha-header flex items-center justify-between mb-3 pb-2 border-b border-border">
        <div className="ha-title-wrap flex items-center gap-2"><span className="ha-icon text-xl leading-none">🏠</span><h2 className="ha-title m-0 text-[1.15rem] font-semibold text-ink">{title}</h2></div>
        {data.last_updated && (
          <span className="ha-last-updated text-xs text-ink-muted" title={data.last_updated}>
            {new Date(data.last_updated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
      </header>

      {actionError && (
        <div className="ha-alert-banner flex items-center justify-between px-3 py-2 mb-3 bg-danger-soft border border-danger/40 rounded-lg text-[0.85rem] text-danger" role="alert">
          <span>⚠️ {actionError}</span>
          <IconButton variant="ghost" size="sm" className={`ha-banner-dismiss relative bg-transparent border-0 text-danger cursor-pointer px-1 py-0 text-[0.9rem] min-w-0 min-h-0 w-auto h-auto ${HA_HIT_48}`} aria-label="Dismiss error" onClick={() => { setActionError(null); }}>✕</IconButton>
        </div>
      )}

      <main className="ha-content flex-1 overflow-y-auto min-h-0 overscroll-contain">
        {hasSections ? (
          <div className="ha-sections-layout flex flex-col gap-5">
            {data.view?.sections?.map((section, sIdx) => (
              <section key={`sec-${sIdx}`} className="ha-section" data-section-index={sIdx}>
                {section.title && <h3 className="ha-section-title m-0 mb-2 text-[0.95rem] font-semibold text-ink-muted uppercase tracking-[0.05em]">{section.title}</h3>}
                <div className="ha-cards-grid grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
                  {section.cards?.map((card, cIdx) => renderCard(card, ctx, `card-${sIdx}-${cIdx}`))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="ha-cards-grid grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
            {cardsToRender.map((card, cIdx) => renderCard(card, ctx, `card-${cIdx}`))}
          </div>
        )}
      </main>
    </div>
  );
});

function renderCard(card: LovelaceCard, ctx: Ctx, key?: string) {
  const cardType = (card.type || '').toLowerCase();
  if (cardType === 'divider') {
    return <div key={key} className="ha-card ha-card-divider ha-divider h-px bg-border my-1 border-0 p-0" />;
  }

  if (cardType === 'grid' && card.cards) {
    return (
      <div key={key} className="ha-card ha-card-grid grid gap-2 p-0 bg-transparent border-0 box-border" style={{ gridTemplateColumns: `repeat(${card.columns || 2}, minmax(0, 1fr))` }}>
        {card.cards.map((sub, idx) => renderCard(sub, ctx, `sub-${idx}`))}
      </div>
    );
  }

  if (cardType === 'entities') {
    return (
      <div key={key} className={`${HA_CARD} ha-card-entities flex flex-col gap-2`}>
        {card.title && <h4 className="ha-card-title m-0 mb-1 text-[0.95rem] font-semibold text-ink">{card.title}</h4>}
        <div className="ha-entity-list flex flex-col gap-2">
          {card.entities?.map((item, idx) => {
            const isObj = typeof item === 'object';
            const entId = typeof item === 'string' ? item : (item.entity ?? '');
            if (!entId || (isObj && item.type === 'divider')) {
              return <div key={`div-${idx}`} className="ha-divider h-px bg-border my-1" />;
            }
            return renderEntityControlRow(entId, ctx, isObj ? item.name : undefined, `ent-${idx}-${entId}`);
          })}
        </div>
      </div>
    );
  }

  const entId = card.entity || '';
  if (cardType === 'thermostat') {
    return renderThermostatCard(entId, ctx, card.title, key);
  }
  if (cardType === 'picture-entity') {
    return renderPictureEntityCard(card, entId, ctx, key);
  }
  if (cardType === 'button') {
    return renderButtonCard(card, entId, ctx, key);
  }
  if (entId) {
    return renderTileCard(entId, ctx, card, key);
  }

  if (card.cards?.length) {
    return (
      <div key={key} className={`${HA_CARD} ha-card-wrapper`}>
        {card.title && <h4 className="ha-card-title m-0 mb-1 text-[0.95rem] font-semibold text-ink">{card.title}</h4>}
        {card.cards.map((c, i) => renderCard(c, ctx, `nested-${i}`))}
      </div>
    );
  }
  return <div key={key} className={`${HA_CARD} ha-card-unknown`}>{card.title || card.name || cardType || 'Card'}</div>;
}

function renderEntityControlRow(entityId: string, ctx: Ctx, customName?: string, key?: string) {
  const domain = getDomain(entityId);
  const entity = ctx.entities[entityId];
  const name = getEntityName(entity, entityId, customName);
  const state = entity?.state ?? 'unavailable';
  return (
    <div key={key} className={`ha-entity-row ha-domain-${domain} flex items-center justify-between px-[0.6rem] py-[0.4rem] rounded-lg ${state === 'on' ? 'is-active bg-surface-elevated/70' : 'bg-glass-inset'}`} data-entity-id={entityId} data-domain={domain} data-state={state}>
      <div className="ha-row-left flex items-center gap-[0.6rem] min-w-0 flex-1"><span className="ha-row-icon text-[1.15rem] shrink-0">{getDomainIcon(domain, state)}</span><div className="ha-row-meta flex flex-col min-w-0"><div className="ha-row-name text-[0.85rem] font-medium truncate">{name}</div><div className="ha-row-state-label text-xs text-ink-muted">{formatStateLabel(domain, state, entity?.attributes)}</div></div></div>
      <div className="ha-row-actions flex items-center shrink-0" data-prevent-screen-swipe="">{renderDomainTouchControls(domain, entityId, ctx, entity)}</div>
    </div>
  );
}

function renderTileCard(entityId: string, ctx: Ctx, card: LovelaceCard, key?: string) {
  const domain = getDomain(entityId);
  const entity = ctx.entities[entityId];
  const name = getEntityName(entity, entityId, card.name || card.title);
  const state = entity?.state ?? 'unavailable';
  return (
    <div key={key} className={`${HA_CARD} ha-card-tile ha-domain-${domain} flex flex-col gap-[0.6rem] ${state === 'on' ? 'is-active' : ''}`} data-entity-id={entityId} data-domain={domain} data-state={state}>
      <div className="ha-tile-header flex items-center gap-[0.6rem]"><span className="ha-tile-icon text-[1.35rem]">{card.icon || getDomainIcon(domain, state)}</span><div className="ha-tile-meta flex flex-col min-w-0"><div className="ha-tile-name text-[0.9rem] font-medium truncate">{name}</div><div className="ha-tile-state text-xs text-ink-muted">{formatStateLabel(domain, state, entity?.attributes)}</div></div></div>
      <div className="ha-tile-controls flex items-center" data-prevent-screen-swipe="">{renderDomainTouchControls(domain, entityId, ctx, entity)}</div>
    </div>
  );
}

function renderButtonCard(card: LovelaceCard, entityId: string, ctx: Ctx, key?: string) {
  const act = card.tap_action;
  const tgt = act?.target as Record<string, unknown> | undefined;
  const svc = act?.service_data as Record<string, unknown> | undefined;
  const dat = act?.data as Record<string, unknown> | undefined;
  const resolvedEntityId =
    typeof tgt?.entity_id === 'string'
      ? tgt.entity_id
      : typeof svc?.entity_id === 'string'
        ? svc.entity_id
        : typeof dat?.entity_id === 'string'
          ? dat.entity_id
          : card.entity || entityId;
  const domain = getDomain(resolvedEntityId);
  const entity = ctx.entities[resolvedEntityId];
  const inFlight = Boolean(ctx.inFlight[resolvedEntityId]);
  const name = getEntityName(entity, resolvedEntityId, card.name || card.title);
  const state = entity?.state ?? 'idle';
  const icon = card.icon || getDomainIcon(domain, state);

  const handleTap = () => {
    if (inFlight) return;
    if (act?.action) {
      if (act.action === 'call-service' || act.action === 'call_service') {
        const full = String(act.service || '');
        const [dom, srv = ''] = full.includes('.') ? full.split('.') : [domain, full];
        void ctx.sendAction({ domain: dom || domain, service: srv, entity_id: resolvedEntityId, service_data: (svc || dat || {}) });
        return;
      }
      if (act.action !== 'toggle') return;
    }
    if (domain === 'scene' || domain === 'script') {
      void ctx.sendAction({ domain, service: 'turn_on', entity_id: resolvedEntityId });
    } else if (domain === 'lock') {
      void ctx.sendAction({ domain: 'lock', service: state === 'locked' ? 'unlock' : 'lock', entity_id: resolvedEntityId });
    } else {
      void ctx.sendAction({ domain, service: 'toggle', entity_id: resolvedEntityId });
    }
  };

  return (
    <Button key={key} variant="ghost" className={`ha-card ha-card-button ha-btn-touch ha-domain-${domain} flex flex-col items-center justify-center gap-[0.35rem] h-auto px-2 py-3 cursor-pointer rounded-xl border text-ink touch-manipulation whitespace-normal box-border active:scale-[0.97] ${state === 'on' ? 'is-active border-accent/50 bg-accent-soft' : 'bg-glass-card border-glass-hairline'}`} data-entity-id={resolvedEntityId} data-domain={domain} data-state={state} data-prevent-screen-swipe="" disabled={inFlight} onClick={handleTap}>
      <span className="ha-btn-card-icon text-2xl">{icon}</span><span className="ha-btn-card-name text-[0.85rem] font-medium">{name}</span><span className="ha-btn-card-state text-[0.7rem] text-ink-muted">{state}</span>
    </Button>
  );
}

function renderThermostatCard(entityId: string, ctx: Ctx, title?: string, key?: string) {
  const entity = ctx.entities[entityId];
  const inFlight = Boolean(ctx.inFlight[entityId]);
  const name = title || getEntityName(entity, entityId);
  const state = entity?.state ?? 'off';
  const cur = entity?.attributes?.current_temperature as number | undefined;
  const target = (entity?.attributes?.temperature as number | undefined) ?? 70;
  const modes = (entity?.attributes?.hvac_modes as string[] | undefined) || ['off', 'heat', 'cool', 'auto'];
  const act = (srv: string, data: Record<string, unknown>) => ctx.sendAction({ domain: 'climate', service: srv, entity_id: entityId, service_data: data });

  return (
    <div key={key} className={`${HA_CARD} ha-card-thermostat flex flex-col gap-4 is-${state}`} data-entity-id={entityId} data-domain="climate" data-state={state}>
      <div className="ha-thermostat-header flex items-center justify-between"><span className="ha-thermostat-icon text-[1.15rem]">🌡️</span><div className="ha-thermostat-title flex-1 ml-2 text-[0.9rem] font-medium">{name}</div><div className="ha-thermostat-state-badge text-[0.7rem] px-[0.4rem] py-[0.15rem] rounded-full bg-surface-elevated font-semibold">{state.toUpperCase()}</div></div>
      <div className="ha-thermostat-body flex flex-col items-center gap-[0.4rem]">
        {cur !== undefined && <div className="ha-current-temp text-[0.8rem] text-ink-muted" title="Current Temperature">Current: <span className="ha-temp-val font-semibold text-ink">{cur}°</span></div>}
        <div className="ha-target-temp-dial flex items-center gap-4" data-prevent-screen-swipe="">
          <IconButton variant="ghost" className={`ha-btn-circle relative min-w-0 min-h-0 w-8 h-8 rounded-full border border-border bg-surface-elevated text-ink text-[1.1rem] flex items-center justify-center cursor-pointer touch-manipulation active:scale-[0.92] ${HA_HIT_48}`} disabled={inFlight} onClick={() => void act('set_temperature', { temperature: target - 1 })} aria-label="Decrease Temperature">-</IconButton>
          <div className="ha-target-display flex flex-col items-center"><span className="ha-target-num text-2xl font-bold tabular-nums">{target}°</span><span className="ha-target-lbl text-[0.65rem] text-ink-muted uppercase">Target</span></div>
          <IconButton variant="ghost" className={`ha-btn-circle relative min-w-0 min-h-0 w-8 h-8 rounded-full border border-border bg-surface-elevated text-ink text-[1.1rem] flex items-center justify-center cursor-pointer touch-manipulation active:scale-[0.92] ${HA_HIT_48}`} disabled={inFlight} onClick={() => void act('set_temperature', { temperature: target + 1 })} aria-label="Increase Temperature">+</IconButton>
        </div>
      </div>
      <div className="ha-thermostat-modes flex flex-wrap gap-1 gap-y-[18px] justify-center" data-prevent-screen-swipe="">
        {modes.map((m) => <Button key={m} variant="ghost" size="sm" className={`ha-btn-mode relative min-w-12 min-h-8 h-auto px-2 py-1 text-xs rounded-full border cursor-pointer capitalize ${HA_HIT_FULL} ${state === m ? 'active bg-accent-soft border-accent/60 text-accent' : 'border-border bg-glass-inset text-ink-muted'}`} disabled={inFlight} onClick={() => void act('set_hvac_mode', { hvac_mode: m })}>{m}</Button>)}
      </div>
    </div>
  );
}

function renderPictureEntityCard(card: LovelaceCard, entityId: string, ctx: Ctx, key?: string) {
  const entity = ctx.entities[entityId];
  const name = getEntityName(entity, entityId, (card.title || card.name));
  const state = entity?.state ?? 'idle';
  const camPic = card.camera_image ? (ctx.entities[card.camera_image]?.attributes?.entity_picture as string | undefined) : undefined;
  const pic = (entity?.attributes?.entity_picture as string | undefined) || camPic || (card.image) || (card.camera_image);
  const cameraTimestamp = ctx.cameraTimestamps[entityId] || (card.camera_image ? ctx.cameraTimestamps[card.camera_image] : undefined);
  const imageSrc = pic ? (cameraTimestamp ? `${pic}${pic.includes('?') ? '&' : '?'}ts=${cameraTimestamp}` : pic) : '';

  const handleTap = () => {
    if (entityId.startsWith('camera.')) {
      ctx.refreshCamera(entityId);
    } else if (card.camera_image) {
      ctx.refreshCamera(card.camera_image);
    } else {
      void ctx.sendAction({ domain: getDomain(entityId), service: 'toggle', entity_id: entityId });
    }
  };

  return (
    <div key={key} className="ha-card ha-card-picture bg-glass-card border border-glass-hairline rounded-xl p-0 overflow-hidden cursor-pointer box-border" data-entity-id={entityId} data-domain={getDomain(entityId)} data-state={state} onClick={handleTap}>
      <div className="ha-picture-container relative w-full aspect-video bg-[rgb(var(--ae-dark-canvas-rgb)/0.4)]">
        {imageSrc ? <img src={imageSrc} alt={name} className="ha-picture-img w-full h-full object-cover block" loading="lazy" /> : <div className="ha-picture-fallback w-full h-full flex items-center justify-center text-ink-muted text-[0.9rem]"><span>📹 {name}</span></div>}
        <div className="ha-picture-footer absolute bottom-0 left-0 right-0 px-[0.6rem] py-[0.4rem] bg-linear-to-t from-black/80 to-transparent flex justify-between items-center text-[0.8rem] text-white"><span className="ha-picture-name font-medium">{name}</span><span className="ha-picture-state text-[0.7rem] text-[rgb(var(--ae-dark-ink-rgb)/0.8)]">{state}</span></div>
      </div>
    </div>
  );
}

// Button handlers fire sendAction and forget it: sendAction tracks in-flight state itself.
function renderLight(entityId: string, isOn: boolean, attrs: Record<string, unknown>, inFlight: boolean, sendAction: (p: ActionPayload) => Promise<void>) {
  const b = typeof attrs.brightness === 'number' ? Math.round((attrs.brightness / 255) * 100) : 0;
  return (
    <div className="ha-controls-light flex flex-wrap items-center gap-[0.4rem] gap-y-[18px]">
      <Button variant="ghost" size="sm" className={`${HA_BTN} ha-btn-toggle ${isOn ? HA_BTN_ON : ''}`} disabled={inFlight} onClick={() => { void sendAction({ domain: 'light', service: 'toggle', entity_id: entityId }); }} data-action="toggle">{isOn ? 'Turn Off' : 'Turn On'}</Button>
      {isOn && (
        <div className="ha-quick-brightness flex flex-wrap gap-[0.2rem] gap-y-[18px]">
          {[25, 50, 100].map((pct) => (
            <Button key={pct} variant="ghost" size="sm" className={`${HA_BTN_SUB} ${b >= pct - 10 && b <= pct + 10 ? HA_SUB_ON : ''}`} disabled={inFlight} onClick={() => { void sendAction({ domain: 'light', service: 'turn_on', entity_id: entityId, service_data: { brightness: Math.round(pct * 2.55) } }); }}>{pct}%</Button>
          ))}
        </div>
      )}
    </div>
  );
}

function renderFan(entityId: string, isOn: boolean, attrs: Record<string, unknown>, inFlight: boolean, sendAction: (p: ActionPayload) => Promise<void>) {
  const pct = typeof attrs.percentage === 'number' ? attrs.percentage : 0;
  return (
    <div className="ha-controls-fan flex flex-wrap items-center gap-[0.4rem] gap-y-[18px]">
      <Button variant="ghost" size="sm" className={`${HA_BTN} ha-btn-toggle ${isOn ? HA_BTN_ON : ''}`} disabled={inFlight} onClick={() => { void sendAction({ domain: 'fan', service: 'toggle', entity_id: entityId }); }} data-action="toggle">{isOn ? 'Turn Off' : 'Turn On'}</Button>
      {isOn && (
        <div className="ha-quick-speeds flex flex-wrap gap-[0.2rem] gap-y-[18px]">
          {[33, 66, 100].map((spd) => (
            <Button key={spd} variant="ghost" size="sm" className={`${HA_BTN_SUB} ${pct >= spd - 15 && pct <= spd + 15 ? HA_SUB_ON : ''}`} disabled={inFlight} onClick={() => { void sendAction({ domain: 'fan', service: 'set_percentage', entity_id: entityId, service_data: { percentage: spd } }); }}>{spd === 33 ? 'Low' : spd === 66 ? 'Med' : 'High'}</Button>
          ))}
        </div>
      )}
    </div>
  );
}

function renderCover(entityId: string, inFlight: boolean, sendAction: (p: ActionPayload) => Promise<void>) {
  return (
    <div className="ha-btn-group flex flex-wrap gap-1 gap-y-[18px] items-center">
      {(['open_cover', 'stop_cover', 'close_cover'] as const).map((s) => (
        <Button key={s} variant="ghost" size="sm" className={`${HA_BTN} ha-btn-cover`} disabled={inFlight} onClick={() => { void sendAction({ domain: 'cover', service: s, entity_id: entityId }); }} data-action={s.split('_')[0]}>{s === 'open_cover' ? 'Open' : s === 'stop_cover' ? 'Stop' : 'Close'}</Button>
      ))}
    </div>
  );
}

function renderMedia(entityId: string, isPlaying: boolean, inFlight: boolean, sendAction: (p: ActionPayload) => Promise<void>) {
  return (
    <div className="ha-btn-group ha-media-btn-group flex flex-wrap gap-1 gap-y-[18px] items-center">
      <IconButton variant="ghost" size="sm" className={HA_BTN_ICON} disabled={inFlight} onClick={() => { void sendAction({ domain: 'media_player', service: 'media_previous_track', entity_id: entityId }); }} data-action="prev" title="Previous Track" aria-label="Previous Track">⏮</IconButton>
      <IconButton variant="ghost" size="sm" className={`${HA_BTN_ICON} ha-btn-play`} disabled={inFlight} onClick={() => { void sendAction({ domain: 'media_player', service: 'media_play_pause', entity_id: entityId }); }} data-action="play-pause" title={isPlaying ? 'Pause' : 'Play'} aria-label={isPlaying ? 'Pause' : 'Play'}>{isPlaying ? '⏸' : '▶'}</IconButton>
      <IconButton variant="ghost" size="sm" className={HA_BTN_ICON} disabled={inFlight} onClick={() => { void sendAction({ domain: 'media_player', service: 'media_next_track', entity_id: entityId }); }} data-action="next" title="Next Track" aria-label="Next Track">⏭</IconButton>
      <IconButton variant="ghost" size="sm" className={HA_BTN_ICON} disabled={inFlight} onClick={() => { void sendAction({ domain: 'media_player', service: 'volume_down', entity_id: entityId }); }} data-action="vol-down" title="Volume Down" aria-label="Volume Down">🔉</IconButton>
      <IconButton variant="ghost" size="sm" className={HA_BTN_ICON} disabled={inFlight} onClick={() => { void sendAction({ domain: 'media_player', service: 'volume_up', entity_id: entityId }); }} data-action="vol-up" title="Volume Up" aria-label="Volume Up">🔊</IconButton>
    </div>
  );
}

function renderDomainTouchControls(domain: string, entityId: string, ctx: Ctx, entity?: EntityState) {
  const inFlight = Boolean(ctx.inFlight[entityId]);
  const state = entity?.state ?? 'off';
  const attrs = entity?.attributes || {};
  const isOn = state === 'on';

  switch (domain) {
    case 'light': return renderLight(entityId, isOn, attrs, inFlight, ctx.sendAction);
    case 'switch': return <Button variant="ghost" size="sm" className={`${HA_BTN} ha-btn-toggle ${isOn ? HA_BTN_ON : ''}`} disabled={inFlight} onClick={() => { void ctx.sendAction({ domain: 'switch', service: 'toggle', entity_id: entityId }); }} data-action="toggle">{isOn ? 'Turn Off' : 'Turn On'}</Button>;
    case 'fan': return renderFan(entityId, isOn, attrs, inFlight, ctx.sendAction);
    case 'cover': return renderCover(entityId, inFlight, ctx.sendAction);
    case 'lock': {
      const isLocked = state === 'locked';
      return <Button variant="ghost" size="sm" className={`${HA_BTN} ${isLocked ? 'ha-btn-locked bg-danger-soft border-danger/50 text-danger' : 'ha-btn-unlocked bg-ok-soft border-ok/50 text-ok'}`} disabled={inFlight} onClick={() => { void ctx.sendAction({ domain: 'lock', service: isLocked ? 'unlock' : 'lock', entity_id: entityId }); }} data-action="toggle-lock">{isLocked ? 'Unlock' : 'Lock'}</Button>;
    }
    case 'climate': {
      const targetTemp = (attrs.temperature as number | undefined) ?? 70;
      return (
        <div className="ha-btn-group flex flex-wrap gap-1 gap-y-[18px] items-center">
          <Button variant="ghost" size="sm" className={`${HA_BTN} ha-btn-temp`} disabled={inFlight} onClick={() => { void ctx.sendAction({ domain: 'climate', service: 'set_temperature', entity_id: entityId, service_data: { temperature: targetTemp - 1 } }); }} data-action="temp-down">-</Button>
          <span className="ha-temp-inline text-[0.85rem] font-semibold min-w-8 text-center tabular-nums">{targetTemp}°</span>
          <Button variant="ghost" size="sm" className={`${HA_BTN} ha-btn-temp`} disabled={inFlight} onClick={() => { void ctx.sendAction({ domain: 'climate', service: 'set_temperature', entity_id: entityId, service_data: { temperature: targetTemp + 1 } }); }} data-action="temp-up">+</Button>
        </div>
      );
    }
    case 'media_player': return renderMedia(entityId, state === 'playing', inFlight, ctx.sendAction);
    case 'camera': return <Button variant="ghost" size="sm" className={`${HA_BTN} ha-btn-camera`} disabled={inFlight} onClick={() => { ctx.refreshCamera(entityId); }} data-action="refresh">Refresh</Button>;
    case 'scene': return <Button variant="ghost" size="sm" className={`${HA_BTN} ha-btn-primary`} disabled={inFlight} onClick={() => { void ctx.sendAction({ domain: 'scene', service: 'turn_on', entity_id: entityId }); }} data-action="activate">Activate</Button>;
    case 'script': return <Button variant="ghost" size="sm" className={`${HA_BTN} ha-btn-primary`} disabled={inFlight} onClick={() => { void ctx.sendAction({ domain: 'script', service: 'turn_on', entity_id: entityId }); }} data-action="run">Run</Button>;
    case 'sensor': return <div className="ha-sensor-pill flex items-center gap-1 px-2 py-[0.2rem] rounded-full bg-glass-inset text-[0.8rem]" data-state={state}><span className="ha-sensor-val font-semibold">{state}</span>{Boolean(attrs.unit_of_measurement) && <span className="ha-sensor-unit text-[0.7rem] text-ink-muted">{String(attrs.unit_of_measurement)}</span>}</div>;
    case 'binary_sensor': return <div className={`ha-binary-pill flex items-center gap-[0.35rem] px-2 py-[0.2rem] rounded-full text-xs ${isOn ? 'is-active bg-ok-soft text-ok' : 'is-clear bg-glass-inset'}`} data-state={state}><span className={`ha-pill-dot w-1.5 h-1.5 rounded-full ${isOn ? 'bg-ok' : 'bg-ink-muted'}`} /><span className="ha-pill-text">{getBinaryLabel(isOn, attrs.device_class as string | undefined)}</span></div>;
    default: return <div className="ha-generic-state text-[0.8rem] text-ink-muted">{state}</div>;
  }
}
