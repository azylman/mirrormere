import { AppHeader } from '@azylman/aerial-ui/app-header';
import { Badge } from '@azylman/aerial-ui/badge';
import { Banner } from '@azylman/aerial-ui/banner';
import { Button } from '@azylman/aerial-ui/button';
import { Card } from '@azylman/aerial-ui/card';
import { Heading } from '@azylman/aerial-ui/heading';
import { Icon } from '@azylman/aerial-ui/icon';
import { Separator } from '@azylman/aerial-ui/separator';
import { Spinner } from '@azylman/aerial-ui/spinner';
import { StatusDot } from '@azylman/aerial-ui/status-dot';
import { Switch } from '@azylman/aerial-ui/switch';
import { Text } from '@azylman/aerial-ui/text';
import { Toggle, ToggleGroup } from '@azylman/aerial-ui/toggle';
import { memo, useCallback, useMemo, useState } from 'react';
import { useWidget } from '../../store/hooks';
import type { WidgetComponentProps } from '../registry';
import { applyOptimisticUpdate, dispatchWidgetAction, formatStateLabel, getBinaryLabel, getDomain, getDomainIcon, getEntityName } from './homeAssistantTypes';
import type { ActionPayload, Ctx, EntityState, HomeAssistantSnapshot, LovelaceCard } from './homeAssistantTypes';

export { applyOptimisticUpdate, dispatchWidgetAction, formatStateLabel, getBinaryLabel, getDomain, getDomainIcon, getEntityName };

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
        <Banner tone="danger" role="alert">
          <Text as="div" size="base" tone="danger" className="ha-error-message">Unable to load Home Assistant dashboard.</Text>
        </Banner>
      </div>
    );
  }

  if (!data || (!data.cards && !data.view && Object.keys(entities).length === 0)) {
    return (
      <div role="status" className="widget-home-assistant widget-ha-loading flex items-center justify-center gap-2 h-full w-full p-8 box-border text-center text-ink overflow-hidden" data-widget-type="home-assistant">
        <Spinner size="sm" aria-hidden="true" />
        <Text as="div" size="base" tone="muted" className="ha-loading-spinner">Loading Home Assistant...</Text>
      </div>
    );
  }

  const ctx: Ctx = { entities, inFlight, sendAction, refreshCamera, cameraTimestamps };
  const hasSections = Boolean(data.view?.sections && data.view.sections.length > 0);

  return (
    <div className="widget-home-assistant flex flex-col h-full w-full min-w-0 p-4 box-border text-ink overflow-hidden" data-widget-type="home-assistant" data-widget-id={id}>
      <div className="mb-3 min-w-0">
        <AppHeader sticky={false} className="ha-header">
          <div className="flex w-full min-w-0 items-center justify-between gap-2">
            <div className="ha-title-wrap flex min-w-0 items-center gap-2"><Text as="span" tone="accent" className="inline-flex shrink-0"><Icon name="home" size={20} className="ha-icon" /></Text><Heading level={2} size="lg" truncate className="ha-title">{title}</Heading></div>
            {data.last_updated && <Text as="span" size="xs" tone="muted" tabular className="ha-last-updated shrink-0" title={data.last_updated}>{new Date(data.last_updated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>}
          </div>
        </AppHeader>
      </div>

      {actionError && (
        <Banner
          tone="danger"
          role="alert"
          className="ha-alert-banner mb-3"
          onDismiss={() => { setActionError(null); }}
          dismissLabel="Dismiss error"
        >
          {actionError}
        </Banner>
      )}

      <section aria-label={title} className="ha-content flex-1 overflow-y-auto min-h-0 min-w-0 overscroll-contain">
        {hasSections ? (
          <div className="ha-sections-layout flex flex-col gap-5 min-w-0">
            {data.view?.sections?.map((section, sIdx) => (
              <section key={`sec-${sIdx}`} aria-label={section.title || undefined} className="ha-section min-w-0" data-section-index={sIdx}>
                {section.title && <div className="mb-2 min-w-0"><Heading level={3} size="sm" tone="muted" truncate className="ha-section-title">{section.title}</Heading></div>}
                <div className="ha-cards-grid grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3 min-w-0">
                  {section.cards?.map((card, cIdx) => renderCard(card, ctx, `card-${sIdx}-${cIdx}`, section.title ? 4 : 3))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className="ha-cards-grid grid grid-cols-[repeat(auto-fit,minmax(min(200px,100%),1fr))] gap-3 min-w-0">
            {cardsToRender.map((card, cIdx) => renderCard(card, ctx, `card-${cIdx}`, 3))}
          </div>
        )}
      </section>
    </div>
  );
});

function renderCard(card: LovelaceCard, ctx: Ctx, key?: string, headingLevel: 3 | 4 = 3) {
  const cardType = (card.type || '').toLowerCase();
  if (cardType === 'divider') {
    return <Separator key={key} className="ha-card ha-card-divider ha-divider my-1" />;
  }

  if (cardType === 'grid' && card.cards) {
    return (
      <div key={key} className="ha-card ha-card-grid grid gap-2 min-w-0" style={{ gridTemplateColumns: `repeat(${card.columns || 2}, minmax(0, 1fr))` }}>
        {card.cards.map((sub, idx) => renderCard(sub, ctx, `sub-${idx}`, headingLevel))}
      </div>
    );
  }

  if (cardType === 'entities') {
    return (
      <Card key={key} padding="default" className="ha-card ha-card-entities">
        {card.title && <Heading level={headingLevel} size="md" truncate className="ha-card-title">{card.title}</Heading>}
        <div className="ha-entity-list flex flex-col gap-2 min-w-0">
          {card.entities?.map((item, idx) => {
            const isObj = typeof item === 'object';
            const entId = typeof item === 'string' ? item : (item.entity ?? '');
            if (!entId || (isObj && item.type === 'divider')) {
              return <Separator key={`div-${idx}`} className="ha-divider my-1" />;
            }
            return renderEntityControlRow(entId, ctx, isObj ? item.name : undefined, `ent-${idx}-${entId}`);
          })}
        </div>
      </Card>
    );
  }

  const entId = card.entity || '';
  if (cardType === 'thermostat') return renderThermostatCard(entId, ctx, card.title, key);
  if (cardType === 'picture-entity') return renderPictureEntityCard(card, entId, ctx, key);
  if (cardType === 'button') return renderButtonCard(card, entId, ctx, key);
  if (entId) return renderTileCard(entId, ctx, card, key);

  if (card.cards?.length) {
    return (
      <Card key={key} padding="default" className="ha-card ha-card-wrapper">
        {card.title && <Heading level={headingLevel} size="md" truncate className="ha-card-title">{card.title}</Heading>}
        {card.cards.map((c, i) => renderCard(c, ctx, `nested-${i}`, headingLevel))}
      </Card>
    );
  }
  return <Card key={key} padding="default" className="ha-card ha-card-unknown"><Text as="span" size="sm" tone="muted" truncate>{card.title || card.name || cardType || 'Card'}</Text></Card>;
}

function renderEntityControlRow(entityId: string, ctx: Ctx, customName?: string, key?: string) {
  const domain = getDomain(entityId);
  const entity = ctx.entities[entityId];
  const name = getEntityName(entity, entityId, customName);
  const state = entity?.state ?? 'unavailable';
  const isOn = state === 'on';
  return (
    <Card
      key={key}
      variant="recessed"
      padding="none"
      selected={isOn}
      className={`ha-entity-row ha-domain-${domain}${isOn ? ' is-active' : ''}`}
      data-entity-id={entityId}
      data-domain={domain}
      data-state={state}
    >
      <div className={`flex w-full flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 ${isOn ? 'bg-accent-soft' : 'bg-surface-muted'}`}>
        <div className="ha-row-left flex items-center gap-2.5 min-w-0 flex-1"><Text as="span" size="lg" className="ha-row-icon shrink-0" aria-hidden="true">{getDomainIcon(domain, state)}</Text><div className="ha-row-meta flex flex-col min-w-0"><Text as="div" size="sm" weight="medium" truncate className="ha-row-name">{name}</Text><Text as="div" size="xs" tone="muted" truncate className="ha-row-state-label">{formatStateLabel(domain, state, entity?.attributes)}</Text></div></div>
        <div className="ha-row-actions flex flex-wrap items-center justify-end gap-2 max-w-full min-w-0" data-prevent-screen-swipe="">{renderDomainTouchControls(domain, entityId, name, ctx, entity)}</div>
      </div>
    </Card>
  );
}

function renderTileCard(entityId: string, ctx: Ctx, card: LovelaceCard, key?: string) {
  const domain = getDomain(entityId);
  const entity = ctx.entities[entityId];
  const name = getEntityName(entity, entityId, card.name || card.title);
  const state = entity?.state ?? 'unavailable';
  return (
    <Card key={key} padding="default" className={`ha-card ha-card-tile ha-domain-${domain} ${state === 'on' ? 'is-active' : ''}`} data-entity-id={entityId} data-domain={domain} data-state={state}>
      <div className="ha-tile-header flex items-center gap-2.5 min-w-0"><Heading as="span" size="xl" aria-hidden="true" className="ha-tile-icon shrink-0">{card.icon || getDomainIcon(domain, state)}</Heading><div className="ha-tile-meta flex flex-col min-w-0"><Text as="div" size="sm" weight="medium" truncate className="ha-tile-name">{name}</Text><Text as="div" size="xs" tone="muted" truncate className="ha-tile-state">{formatStateLabel(domain, state, entity?.attributes)}</Text></div></div>
      <div className="ha-tile-controls flex flex-wrap items-center gap-2 min-w-0" data-prevent-screen-swipe="">{renderDomainTouchControls(domain, entityId, name, ctx, entity)}</div>
    </Card>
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
    <Card
      key={key} padding="none"
      selected={state === 'on'}
      interactive render={<button type="button" disabled={inFlight} aria-busy={inFlight || undefined} onClick={handleTap} />}
      className={`ha-card ha-card-button ha-btn-touch ha-domain-${domain} items-center justify-center touch-manipulation${state === 'on' ? ' is-active' : ''}`}
      data-entity-id={resolvedEntityId} data-domain={domain} data-state={state} data-prevent-screen-swipe=""
    >
      <span className="flex flex-col items-center justify-center gap-1.5 min-w-0 max-w-full p-3">
        <Heading as="span" size="2xl" aria-hidden="true" className="ha-btn-card-icon">{icon}</Heading>
        <Text as="span" size="sm" weight="medium" truncate className="ha-btn-card-name max-w-full">{name}</Text>
        <Text as="span" size="xs" tone="muted" truncate className="ha-btn-card-state max-w-full">{state}</Text>
      </span>
    </Card>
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
    <Card key={key} padding="default" className={`ha-card ha-card-thermostat is-${state}`} data-entity-id={entityId} data-domain="climate" data-state={state}>
      <div className="ha-thermostat-header flex items-center justify-between gap-2 min-w-0">
        <Text as="span" tone="accent" className="inline-flex shrink-0"><Icon name="gauge" size={18} className="ha-thermostat-icon" /></Text>
        <Text as="div" size="sm" weight="medium" truncate className="ha-thermostat-title flex-1 min-w-0">{name}</Text>
        <Badge tone={state === 'off' ? 'neutral' : 'accent'} className="ha-thermostat-state-badge shrink-0">{state.toUpperCase()}</Badge>
      </div>
      <div className="ha-thermostat-body flex flex-col items-center gap-1.5 min-w-0">
        {cur !== undefined && <Text as="div" size="sm" tone="muted" className="ha-current-temp" title="Current Temperature">Current: <Text as="span" size="sm" weight="semibold" className="ha-temp-val">{cur}°</Text></Text>}
        <div className="ha-target-temp-dial flex items-center gap-4" data-prevent-screen-swipe="">
          <Button variant="secondary" size="sm" iconOnly touchTarget className="ha-btn-circle" disabled={inFlight} onClick={() => void act('set_temperature', { temperature: target - 1 })} aria-label="Decrease Temperature">-</Button>
          <div className="ha-target-display flex flex-col items-center"><Heading as="span" size="2xl" className="ha-target-num tabular-nums">{target}°</Heading><Text as="span" size="xs" tone="muted" uppercase className="ha-target-lbl">Target</Text></div>
          <Button variant="secondary" size="sm" iconOnly touchTarget className="ha-btn-circle" disabled={inFlight} onClick={() => void act('set_temperature', { temperature: target + 1 })} aria-label="Increase Temperature">+</Button>
        </div>
      </div>
      <div className="flex justify-center min-w-0" data-prevent-screen-swipe="">
        {/* gap-y-5 separates wrapped rows so min-h-12 touch targets on h-8 toggles do not overlap */}
        <ToggleGroup aria-label={`${name} HVAC mode`} variant="segmented" size="sm" touchTarget disabled={inFlight} value={[state]} onValueChange={(values) => { const next = values[0]; if (next !== undefined) void act('set_hvac_mode', { hvac_mode: next }); }} className="ha-thermostat-modes flex-wrap justify-center gap-y-5">
          {modes.map((m) => <Toggle key={m} value={m} className={`ha-btn-mode${state === m ? ' active' : ''}`}>{m ? m.charAt(0).toUpperCase() + m.slice(1) : m}</Toggle>)}
        </ToggleGroup>
      </div>
    </Card>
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
    <Card
      key={key}
      padding="none"
      interactive
      render={<button type="button" onClick={handleTap} />}
      className="ha-card ha-card-picture w-full"
      data-entity-id={entityId}
      data-domain={getDomain(entityId)}
      data-state={state}
    >
      <span className="ha-picture-container relative block w-full aspect-video bg-scrim">
        {imageSrc ? <img src={imageSrc} alt={name} className="ha-picture-img w-full h-full object-cover block" loading="lazy" /> : <span className="ha-picture-fallback w-full h-full flex items-center justify-center gap-1.5 px-2 text-media-ink"><Icon name="camera" size={16} className="shrink-0" /><Text as="span" size="sm" tone="media" truncate>{name}</Text></span>}
        <span className="ha-picture-footer bg-linear-to-t from-media-scrim to-transparent absolute bottom-0 left-0 right-0 px-2.5 py-1.5 flex justify-between items-center gap-2 min-w-0"><Text as="span" size="sm" weight="medium" tone="media" truncate className="ha-picture-name min-w-0">{name}</Text><Text as="span" size="xs" tone="media" className="ha-picture-state shrink-0">{state}</Text></span>
      </span>
    </Card>
  );
}

// Button handlers fire sendAction and forget it: sendAction tracks in-flight state itself.
function renderLight(entityId: string, name: string, isOn: boolean, attrs: Record<string, unknown>, inFlight: boolean, sendAction: (p: ActionPayload) => Promise<void>) {
  const b = typeof attrs.brightness === 'number' ? Math.round((attrs.brightness / 255) * 100) : 0;
  return (
    <div className="ha-controls-light flex flex-wrap items-center gap-1.5 gap-y-5 min-w-0">
      <Toggle variant="segmented" size="sm" touchTarget pressed={isOn} aria-label={`${isOn ? 'Turn Off' : 'Turn On'} ${name}`} className={`ha-btn ha-btn-toggle${isOn ? ' is-on' : ''}`} disabled={inFlight} onPressedChange={() => { void sendAction({ domain: 'light', service: 'toggle', entity_id: entityId }); }} data-action="toggle">{isOn ? 'Turn Off' : 'Turn On'}</Toggle>
      {isOn && (
        <div className="ha-quick-brightness flex flex-wrap gap-1 gap-y-5 min-w-0">
          {[25, 50, 100].map((pct) => {
            const isActive = b >= pct - 10 && b <= pct + 10;
            return (
              <Toggle key={pct} variant="segmented" size="sm" touchTarget pressed={isActive} aria-label={`${pct}% ${name} brightness`} className={`ha-btn-sub${isActive ? ' active' : ''}`} disabled={inFlight} onPressedChange={() => { void sendAction({ domain: 'light', service: 'turn_on', entity_id: entityId, service_data: { brightness: Math.round(pct * 2.55) } }); }}>{pct}%</Toggle>
            );
          })}
        </div>
      )}
    </div>
  );
}

function renderFan(entityId: string, name: string, isOn: boolean, attrs: Record<string, unknown>, inFlight: boolean, sendAction: (p: ActionPayload) => Promise<void>) {
  const pct = typeof attrs.percentage === 'number' ? attrs.percentage : 0;
  return (
    <div className="ha-controls-fan flex flex-wrap items-center gap-1.5 gap-y-5 min-w-0">
      <Toggle variant="segmented" size="sm" touchTarget pressed={isOn} aria-label={`${isOn ? 'Turn Off' : 'Turn On'} ${name}`} className={`ha-btn ha-btn-toggle${isOn ? ' is-on' : ''}`} disabled={inFlight} onPressedChange={() => { void sendAction({ domain: 'fan', service: 'toggle', entity_id: entityId }); }} data-action="toggle">{isOn ? 'Turn Off' : 'Turn On'}</Toggle>
      {isOn && (
        <div className="ha-quick-speeds flex flex-wrap gap-1 gap-y-5 min-w-0">
          {[33, 66, 100].map((spd) => {
            const isActive = pct >= spd - 15 && pct <= spd + 15;
            const speedLabel = spd === 33 ? 'Low' : spd === 66 ? 'Med' : 'High';
            return (
              <Toggle key={spd} variant="segmented" size="sm" touchTarget pressed={isActive} aria-label={`${speedLabel} ${name} speed`} className={`ha-btn-sub${isActive ? ' active' : ''}`} disabled={inFlight} onPressedChange={() => { void sendAction({ domain: 'fan', service: 'set_percentage', entity_id: entityId, service_data: { percentage: spd } }); }}>{speedLabel}</Toggle>
            );
          })}
        </div>
      )}
    </div>
  );
}

function renderCover(entityId: string, name: string, inFlight: boolean, sendAction: (p: ActionPayload) => Promise<void>) {
  return (
    <div role="group" aria-label={`${name} cover controls`} className="ha-btn-group flex flex-wrap gap-1 gap-y-5 items-center min-w-0">
      {(['open_cover', 'stop_cover', 'close_cover'] as const).map((s) => {
        const label = s === 'open_cover' ? 'Open' : s === 'stop_cover' ? 'Stop' : 'Close';
        return (
          <Button key={s} variant="secondary" size="sm" touchTarget aria-label={`${label} ${name}`} className="ha-btn ha-btn-cover" disabled={inFlight} onClick={() => { void sendAction({ domain: 'cover', service: s, entity_id: entityId }); }} data-action={s.split('_')[0]}>
            {label}
          </Button>
        );
      })}
    </div>
  );
}

function renderMedia(entityId: string, name: string, isPlaying: boolean, inFlight: boolean, sendAction: (p: ActionPayload) => Promise<void>) {
  return (
    <div role="group" aria-label={`${name} media controls`} className="ha-btn-group ha-media-btn-group flex flex-wrap gap-1 gap-y-5 items-center min-w-0">
      <Button variant="secondary" size="sm" iconOnly touchTarget className="ha-btn ha-btn-icon" disabled={inFlight} onClick={() => { void sendAction({ domain: 'media_player', service: 'media_previous_track', entity_id: entityId }); }} data-action="prev" title="Previous Track" aria-label="Previous Track"><Icon name="skip-back" size={16} /></Button>
      <Button variant="secondary" size="sm" iconOnly touchTarget className="ha-btn ha-btn-icon ha-btn-play" disabled={inFlight} onClick={() => { void sendAction({ domain: 'media_player', service: 'media_play_pause', entity_id: entityId }); }} data-action="play-pause" title={isPlaying ? 'Pause' : 'Play'} aria-label={isPlaying ? 'Pause' : 'Play'}><Icon name={isPlaying ? 'pause' : 'play'} size={16} /></Button>
      <Button variant="secondary" size="sm" iconOnly touchTarget className="ha-btn ha-btn-icon" disabled={inFlight} onClick={() => { void sendAction({ domain: 'media_player', service: 'media_next_track', entity_id: entityId }); }} data-action="next" title="Next Track" aria-label="Next Track"><Icon name="skip-forward" size={16} /></Button>
      <Button variant="secondary" size="sm" iconOnly touchTarget className="ha-btn ha-btn-icon" disabled={inFlight} onClick={() => { void sendAction({ domain: 'media_player', service: 'volume_down', entity_id: entityId }); }} data-action="vol-down" title="Volume Down" aria-label="Volume Down"><Icon name="volume-1" size={16} /></Button>
      <Button variant="secondary" size="sm" iconOnly touchTarget className="ha-btn ha-btn-icon" disabled={inFlight} onClick={() => { void sendAction({ domain: 'media_player', service: 'volume_up', entity_id: entityId }); }} data-action="vol-up" title="Volume Up" aria-label="Volume Up"><Icon name="volume-2" size={16} /></Button>
    </div>
  );
}

function renderDomainTouchControls(domain: string, entityId: string, name: string, ctx: Ctx, entity?: EntityState) {
  const inFlight = Boolean(ctx.inFlight[entityId]);
  const state = entity?.state ?? 'off';
  const attrs = entity?.attributes || {};
  const isOn = state === 'on';

  switch (domain) {
    case 'light': return renderLight(entityId, name, isOn, attrs, inFlight, ctx.sendAction);
    case 'switch': return <Switch size="md" touchTarget checked={isOn} disabled={inFlight} onCheckedChange={() => { void ctx.sendAction({ domain: 'switch', service: 'toggle', entity_id: entityId }); }} data-action="toggle" aria-label={name} className={`ha-btn ha-btn-toggle${isOn ? ' is-on' : ''}`} />;
    case 'fan': return renderFan(entityId, name, isOn, attrs, inFlight, ctx.sendAction);
    case 'cover': return renderCover(entityId, name, inFlight, ctx.sendAction);
    case 'lock': {
      const isLocked = state === 'locked';
      return <Button variant={isLocked ? 'danger' : 'secondary'} size="sm" touchTarget aria-label={`${isLocked ? 'Unlock' : 'Lock'} ${name}`} className={`ha-btn ${isLocked ? 'ha-btn-locked' : 'ha-btn-unlocked'}`} disabled={inFlight} onClick={() => { void ctx.sendAction({ domain: 'lock', service: isLocked ? 'unlock' : 'lock', entity_id: entityId }); }} data-action="toggle-lock">{isLocked ? 'Unlock' : 'Lock'}</Button>;
    }
    case 'climate': {
      const targetTemp = (attrs.temperature as number | undefined) ?? 70;
      return (
        <div role="group" aria-label={`${name} temperature controls`} className="ha-btn-group flex flex-wrap gap-1 gap-y-5 items-center min-w-0">
          <Button variant="secondary" size="sm" iconOnly touchTarget className="ha-btn ha-btn-temp" disabled={inFlight} onClick={() => { void ctx.sendAction({ domain: 'climate', service: 'set_temperature', entity_id: entityId, service_data: { temperature: targetTemp - 1 } }); }} data-action="temp-down" aria-label="Decrease Temperature">-</Button>
          <Text as="span" size="sm" weight="semibold" align="center" tabular className="ha-temp-inline min-w-8">{targetTemp}°</Text>
          <Button variant="secondary" size="sm" iconOnly touchTarget className="ha-btn ha-btn-temp" disabled={inFlight} onClick={() => { void ctx.sendAction({ domain: 'climate', service: 'set_temperature', entity_id: entityId, service_data: { temperature: targetTemp + 1 } }); }} data-action="temp-up" aria-label="Increase Temperature">+</Button>
        </div>
      );
    }
    case 'media_player': return renderMedia(entityId, name, state === 'playing', inFlight, ctx.sendAction);
    case 'camera': return <Button variant="secondary" size="sm" touchTarget aria-label={`Refresh ${name}`} className="ha-btn ha-btn-camera" disabled={inFlight} onClick={() => { ctx.refreshCamera(entityId); }} data-action="refresh">Refresh</Button>;
    case 'scene': return <Button variant="primary" size="sm" touchTarget aria-label={`Activate ${name}`} className="ha-btn ha-btn-primary" disabled={inFlight} onClick={() => { void ctx.sendAction({ domain: 'scene', service: 'turn_on', entity_id: entityId }); }} data-action="activate">Activate</Button>;
    case 'script': return <Button variant="primary" size="sm" touchTarget aria-label={`Run ${name}`} className="ha-btn ha-btn-primary" disabled={inFlight} onClick={() => { void ctx.sendAction({ domain: 'script', service: 'turn_on', entity_id: entityId }); }} data-action="run">Run</Button>;
    case 'sensor': return <Badge tone="neutral" className="ha-sensor-pill max-w-full" data-state={state}><Text as="span" size="xs" weight="semibold" truncate className="ha-sensor-val">{state}</Text>{Boolean(attrs.unit_of_measurement) && <Text as="span" size="xs" tone="muted" className="ha-sensor-unit shrink-0">{String(attrs.unit_of_measurement)}</Text>}</Badge>;
    case 'binary_sensor': return <Badge tone={isOn ? 'ok' : 'neutral'} className={`ha-binary-pill ${isOn ? 'is-active' : 'is-clear'}`} data-state={state}><StatusDot tone={isOn ? 'ok' : 'neutral'} className="ha-pill-dot" /><span className="ha-pill-text">{getBinaryLabel(isOn, attrs.device_class as string | undefined)}</span></Badge>;
    default: return <Text as="div" size="sm" tone="muted" truncate className="ha-generic-state max-w-full">{state}</Text>;
  }
}
