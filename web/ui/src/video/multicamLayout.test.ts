import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ASPECT_RATIO,
  solveMultiCamLayout,
  type StreamAspect,
  type TileRect,
} from './multicamLayout';

function expectValidPartition(rects: Map<string, TileRect>, items: readonly StreamAspect[]): void {
  expect(rects.size).toBe(items.length);
  const list = items.map((item) => {
    const rect = rects.get(item.id);
    expect(rect, `missing rect for ${item.id}`).toBeDefined();
    return rect!;
  });

  let totalPctArea = 0;
  for (const r of list) {
    expect(r.leftPct).toBeGreaterThanOrEqual(-1e-6);
    expect(r.topPct).toBeGreaterThanOrEqual(-1e-6);
    expect(r.widthPct).toBeGreaterThan(0);
    expect(r.heightPct).toBeGreaterThan(0);
    expect(r.leftPct + r.widthPct).toBeLessThanOrEqual(100 + 1e-6);
    expect(r.topPct + r.heightPct).toBeLessThanOrEqual(100 + 1e-6);
    totalPctArea += r.widthPct * r.heightPct;
  }

  // Exact tiling: no overlap and full viewport coverage.
  expect(totalPctArea).toBeCloseTo(10000, 4);
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]!;
      const b = list[j]!;
      const overlapX = Math.max(0, Math.min(a.leftPct + a.widthPct, b.leftPct + b.widthPct) - Math.max(a.leftPct, b.leftPct));
      const overlapY = Math.max(0, Math.min(a.topPct + a.heightPct, b.topPct + b.heightPct) - Math.max(a.topPct, b.topPct));
      expect(overlapX * overlapY, `overlap between ${a.id} and ${b.id}`).toBeLessThan(1e-6);
    }
  }
}

describe('solveMultiCamLayout', () => {
  it('returns empty map for empty items and full viewport for a single stream', () => {
    expect(solveMultiCamLayout(1920, 1080, []).size).toBe(0);

    const single = solveMultiCamLayout(1080, 1920, [{ id: 'doorbell', aspectRatio: 3 / 4 }]);
    expect(single.get('doorbell')).toEqual({
      id: 'doorbell',
      leftPct: 0,
      topPct: 0,
      widthPct: 100,
      heightPct: 100,
    });
  });

  it('falls back to DEFAULT_ASPECT_RATIO for non-finite or non-positive aspect ratios and clamps extremes', () => {
    expect(DEFAULT_ASPECT_RATIO).toBeCloseTo(16 / 9, 6);

    const fallbackItems: StreamAspect[] = [
      { id: 'nan', aspectRatio: Number.NaN },
      { id: 'zero', aspectRatio: 0 },
      { id: 'neg', aspectRatio: -1 },
      { id: 'inf', aspectRatio: Number.POSITIVE_INFINITY },
    ];
    const fallbackRects = solveMultiCamLayout(1920, 1080, fallbackItems);
    expectValidPartition(fallbackRects, fallbackItems);
    for (const item of fallbackItems) {
      expect(fallbackRects.get(item.id)!.widthPct).toBeCloseTo(50, 4);
      expect(fallbackRects.get(item.id)!.heightPct).toBeCloseTo(50, 4);
    }

    const extremeItems: StreamAspect[] = [
      { id: 'ultra_tall', aspectRatio: 0.1 },
      { id: 'ultra_wide', aspectRatio: 10.0 },
    ];
    const clampedRects = solveMultiCamLayout(1920, 1080, extremeItems);
    expectValidPartition(clampedRects, extremeItems);
    // Clamped to 0.4 and 3.0 -> wide gets ~3.0 / 3.4 of width in side-by-side layout.
    expect(clampedRects.get('ultra_wide')!.widthPct).toBeCloseTo((3.0 / 3.4) * 100, 3);
    expect(clampedRects.get('ultra_tall')!.widthPct).toBeCloseTo((0.4 / 3.4) * 100, 3);
  });

  it('falls back cleanly when viewport dimensions are invalid', () => {
    const items: StreamAspect[] = [
      { id: 'cam_a', aspectRatio: 16 / 9 },
      { id: 'cam_b', aspectRatio: 3 / 4 },
    ];
    const rects = solveMultiCamLayout(0, Number.NaN, items);
    expectValidPartition(rects, items);
    // Default fallback viewport is landscape 1920x1080 -> side-by-side.
    expect(rects.get('cam_a')!.topPct).toBe(0);
    expect(rects.get('cam_b')!.topPct).toBe(0);
    expect(rects.get('cam_a')!.heightPct).toBe(100);
    expect(rects.get('cam_b')!.heightPct).toBe(100);
  });

  it('stacks Driveway + Doorbell vertically on portrait (1080x1920) with Doorbell getting more height', () => {
    for (const doorbellRatio of [3 / 4, 9 / 16]) {
      const items: StreamAspect[] = [
        { id: 'driveway', aspectRatio: 16 / 9 },
        { id: 'doorbell', aspectRatio: doorbellRatio },
      ];
      const rects = solveMultiCamLayout(1080, 1920, items);
      expectValidPartition(rects, items);

      const driveway = rects.get('driveway')!;
      const doorbell = rects.get('doorbell')!;
      expect(driveway.widthPct).toBeCloseTo(100, 4);
      expect(doorbell.widthPct).toBeCloseTo(100, 4);
      expect(driveway.topPct).toBeCloseTo(0, 4);
      expect(doorbell.topPct).toBeCloseTo(driveway.heightPct, 4);
      expect(doorbell.heightPct).toBeGreaterThan(driveway.heightPct);
    }
  });

  it('packs Driveway + Doorbell side-by-side on landscape (1920x1080) with Driveway getting more width', () => {
    for (const doorbellRatio of [3 / 4, 9 / 16]) {
      const items: StreamAspect[] = [
        { id: 'driveway', aspectRatio: 16 / 9 },
        { id: 'doorbell', aspectRatio: doorbellRatio },
      ];
      const rects = solveMultiCamLayout(1920, 1080, items);
      expectValidPartition(rects, items);

      const driveway = rects.get('driveway')!;
      const doorbell = rects.get('doorbell')!;
      expect(driveway.heightPct).toBeCloseTo(100, 4);
      expect(doorbell.heightPct).toBeCloseTo(100, 4);
      expect(driveway.leftPct).toBeCloseTo(0, 4);
      expect(doorbell.leftPct).toBeCloseTo(driveway.widthPct, 4);
      expect(driveway.widthPct).toBeGreaterThan(doorbell.widthPct);
    }
  });

  it('packs 3 mixed cameras (including non-contiguous portrait middle) without overlap on portrait and landscape', () => {
    const items: StreamAspect[] = [
      { id: 'driveway', aspectRatio: 16 / 9 },
      { id: 'doorbell', aspectRatio: 3 / 4 },
      { id: 'backyard', aspectRatio: 16 / 9 },
    ];

    const portraitRects = solveMultiCamLayout(1080, 1920, items);
    expectValidPartition(portraitRects, items);

    const landscapeRects = solveMultiCamLayout(1920, 1080, items);
    expectValidPartition(landscapeRects, items);
    // On landscape, the tall doorbell should receive its own full-height column while the two 16:9 feeds stack.
    expect(landscapeRects.get('doorbell')!.heightPct).toBeCloseTo(100, 4);
    expect(landscapeRects.get('driveway')!.heightPct).toBeCloseTo(50, 4);
    expect(landscapeRects.get('backyard')!.heightPct).toBeCloseTo(50, 4);
  });

  it('packs 4 cameras cleanly across mixed and uniform orientations on portrait and landscape', () => {
    const uniform: StreamAspect[] = [
      { id: 'c1', aspectRatio: 16 / 9 },
      { id: 'c2', aspectRatio: 16 / 9 },
      { id: 'c3', aspectRatio: 16 / 9 },
      { id: 'c4', aspectRatio: 16 / 9 },
    ];
    const uniformLandscape = solveMultiCamLayout(1920, 1080, uniform);
    expectValidPartition(uniformLandscape, uniform);
    // Tie preserves natural 2x2 insertion order.
    expect(uniformLandscape.get('c1')).toMatchObject({ leftPct: 0, topPct: 0, widthPct: 50, heightPct: 50 });
    expect(uniformLandscape.get('c2')).toMatchObject({ leftPct: 50, topPct: 0, widthPct: 50, heightPct: 50 });
    expect(uniformLandscape.get('c3')).toMatchObject({ leftPct: 0, topPct: 50, widthPct: 50, heightPct: 50 });
    expect(uniformLandscape.get('c4')).toMatchObject({ leftPct: 50, topPct: 50, widthPct: 50, heightPct: 50 });

    const mixedFour: StreamAspect[] = [
      { id: 'driveway', aspectRatio: 16 / 9 },
      { id: 'doorbell', aspectRatio: 9 / 16 },
      { id: 'side', aspectRatio: 3 / 4 },
      { id: 'backyard', aspectRatio: 16 / 9 },
    ];
    const mixedPortrait = solveMultiCamLayout(1080, 1920, mixedFour);
    const mixedLandscape = solveMultiCamLayout(1920, 1080, mixedFour);
    expectValidPartition(mixedPortrait, mixedFour);
    expectValidPartition(mixedLandscape, mixedFour);

    // Every tile keeps a readable share of both dimensions (no starved sliver).
    for (const rects of [mixedPortrait, mixedLandscape]) {
      for (const rect of rects.values()) {
        expect(rect.widthPct).toBeGreaterThan(22);
        expect(rect.heightPct).toBeGreaterThan(22);
      }
    }
  });

  it('handles 5 streams defensively with valid non-overlapping bounds', () => {
    const items: StreamAspect[] = [
      { id: 's1', aspectRatio: 16 / 9 },
      { id: 's2', aspectRatio: 4 / 3 },
      { id: 's3', aspectRatio: 3 / 4 },
      { id: 's4', aspectRatio: 16 / 9 },
      { id: 's5', aspectRatio: 9 / 16 },
    ];
    expectValidPartition(solveMultiCamLayout(1920, 1080, items), items);
    expectValidPartition(solveMultiCamLayout(1080, 1920, items), items);
  });
});
