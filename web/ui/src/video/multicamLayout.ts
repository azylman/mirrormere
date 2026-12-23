export interface StreamAspect {
  id: string;
  aspectRatio: number;
}

export interface TileRect {
  id: string;
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
}

export const DEFAULT_ASPECT_RATIO = 16 / 9;

const MIN_ASPECT_RATIO = 0.4;
const MAX_ASPECT_RATIO = 3.0;
const SCORE_EPSILON = 1e-6;

interface NormalizedItem {
  id: string;
  aspectRatio: number;
}

interface CandidateLayout {
  rects: TileRect[];
  /** Sum of log(rendered video area) — maximizes rendered area without starving any tile. */
  score: number;
}

function clampAspectRatio(aspectRatio: number): number {
  if (!Number.isFinite(aspectRatio) || aspectRatio <= 0) {
    return DEFAULT_ASPECT_RATIO;
  }
  return Math.min(MAX_ASPECT_RATIO, Math.max(MIN_ASPECT_RATIO, aspectRatio));
}

function normalizeViewport(viewportWidth: number, viewportHeight: number): { width: number; height: number } {
  const width = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1920;
  const height = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 1080;
  return { width, height };
}

function containArea(boxWidth: number, boxHeight: number, aspectRatio: number): number {
  if (boxWidth <= 0 || boxHeight <= 0) return 0;
  const fitWidth = Math.min(boxWidth, boxHeight * aspectRatio);
  const fitHeight = fitWidth / aspectRatio;
  return fitWidth * fitHeight;
}

function layoutHorizontalBand(
  items: readonly NormalizedItem[],
  leftPct: number,
  topPct: number,
  widthPct: number,
  heightPct: number,
  viewportWidth: number,
  viewportHeight: number,
): CandidateLayout {
  const sumAspect = items.reduce((acc, item) => acc + item.aspectRatio, 0);
  const rects: TileRect[] = [];
  let cursorLeft = leftPct;
  let score = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    const isLast = i === items.length - 1;
    const tileWidthPct = isLast
      ? Math.max(0, leftPct + widthPct - cursorLeft)
      : (widthPct * item.aspectRatio) / sumAspect;

    rects.push({
      id: item.id,
      leftPct: cursorLeft,
      topPct,
      widthPct: tileWidthPct,
      heightPct,
    });
    const tileArea = containArea(
      (tileWidthPct / 100) * viewportWidth,
      (heightPct / 100) * viewportHeight,
      item.aspectRatio,
    );
    score += Math.log(Math.max(1, tileArea));
    cursorLeft += tileWidthPct;
  }

  return { rects, score };
}

function layoutVerticalBand(
  items: readonly NormalizedItem[],
  leftPct: number,
  topPct: number,
  widthPct: number,
  heightPct: number,
  viewportWidth: number,
  viewportHeight: number,
): CandidateLayout {
  const sumInvAspect = items.reduce((acc, item) => acc + 1 / item.aspectRatio, 0);
  const rects: TileRect[] = [];
  let cursorTop = topPct;
  let score = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item) continue;
    const isLast = i === items.length - 1;
    const tileHeightPct = isLast
      ? Math.max(0, topPct + heightPct - cursorTop)
      : (heightPct * (1 / item.aspectRatio)) / sumInvAspect;

    rects.push({
      id: item.id,
      leftPct,
      topPct: cursorTop,
      widthPct,
      heightPct: tileHeightPct,
    });
    const tileArea = containArea(
      (widthPct / 100) * viewportWidth,
      (tileHeightPct / 100) * viewportHeight,
      item.aspectRatio,
    );
    score += Math.log(Math.max(1, tileArea));
    cursorTop += tileHeightPct;
  }

  return { rects, score };
}

function evaluateTwoRowSplit(
  topItems: readonly NormalizedItem[],
  bottomItems: readonly NormalizedItem[],
  viewportWidth: number,
  viewportHeight: number,
): CandidateLayout {
  const topAspect = topItems.reduce((acc, item) => acc + item.aspectRatio, 0);
  const bottomAspect = bottomItems.reduce((acc, item) => acc + item.aspectRatio, 0);
  const invTop = 1 / topAspect;
  const invBottom = 1 / bottomAspect;
  const topHeightPct = (100 * invTop) / (invTop + invBottom);
  const bottomHeightPct = 100 - topHeightPct;

  const topLayout = layoutHorizontalBand(topItems, 0, 0, 100, topHeightPct, viewportWidth, viewportHeight);
  const bottomLayout = layoutHorizontalBand(
    bottomItems,
    0,
    topHeightPct,
    100,
    bottomHeightPct,
    viewportWidth,
    viewportHeight,
  );
  return {
    rects: [...topLayout.rects, ...bottomLayout.rects],
    score: topLayout.score + bottomLayout.score,
  };
}

function evaluateTwoColumnSplit(
  leftItems: readonly NormalizedItem[],
  rightItems: readonly NormalizedItem[],
  viewportWidth: number,
  viewportHeight: number,
): CandidateLayout {
  const leftAspect = 1 / leftItems.reduce((acc, item) => acc + 1 / item.aspectRatio, 0);
  const rightAspect = 1 / rightItems.reduce((acc, item) => acc + 1 / item.aspectRatio, 0);
  const leftWidthPct = (100 * leftAspect) / (leftAspect + rightAspect);
  const rightWidthPct = 100 - leftWidthPct;

  const leftLayout = layoutVerticalBand(leftItems, 0, 0, leftWidthPct, 100, viewportWidth, viewportHeight);
  const rightLayout = layoutVerticalBand(
    rightItems,
    leftWidthPct,
    0,
    rightWidthPct,
    100,
    viewportWidth,
    viewportHeight,
  );
  return {
    rects: [...leftLayout.rects, ...rightLayout.rects],
    score: leftLayout.score + rightLayout.score,
  };
}

function buildTwoBandPartitions(items: readonly NormalizedItem[]): [NormalizedItem[], NormalizedItem[]][] {
  const n = items.length;
  const seen = new Set<string>();
  const partitions: [NormalizedItem[], NormalizedItem[]][] = [];

  const pushPartition = (first: NormalizedItem[], second: NormalizedItem[]): void => {
    if (first.length === 0 || second.length === 0) return;
    const key = `${first.map((item) => item.id).join('\0')}|${second.map((item) => item.id).join('\0')}`;
    if (seen.has(key)) return;
    seen.add(key);
    partitions.push([first, second]);
  };

  // Prefer contiguous splits in insertion order so area ties preserve natural ordering.
  if (n >= 4) {
    const mid = Math.ceil(n / 2);
    pushPartition(items.slice(0, mid), items.slice(mid));
  }
  for (let cut = 1; cut < n; cut++) {
    pushPartition(items.slice(0, cut), items.slice(cut));
  }

  // For 3-4 streams, also test non-contiguous groupings so mixed portrait/landscape
  // arrival orders (e.g. horizontal, vertical, horizontal) can pair matching orientations.
  if (n === 3 || n === 4) {
    const totalMasks = 1 << n;
    for (let mask = 1; mask < totalMasks - 1; mask++) {
      const first: NormalizedItem[] = [];
      const second: NormalizedItem[] = [];
      for (let bit = 0; bit < n; bit++) {
        const item = items[bit];
        if (!item) continue;
        if ((mask & (1 << bit)) !== 0) {
          first.push(item);
        } else {
          second.push(item);
        }
      }
      pushPartition(first, second);
    }
  }

  return partitions;
}

/**
 * Computes non-overlapping percentage bounds inside [0, 100] that maximize
 * rendered `object-fit: contain` video area without starving any stream.
 */
export function solveMultiCamLayout(
  viewportWidth: number,
  viewportHeight: number,
  items: readonly StreamAspect[],
): Map<string, TileRect> {
  const result = new Map<string, TileRect>();
  if (items.length === 0) return result;

  const normalized: NormalizedItem[] = items.map((item) => ({
    id: item.id,
    aspectRatio: clampAspectRatio(item.aspectRatio),
  }));

  if (normalized.length === 1) {
    const only = normalized[0];
    if (only) {
      result.set(only.id, { id: only.id, leftPct: 0, topPct: 0, widthPct: 100, heightPct: 100 });
    }
    return result;
  }

  const { width, height } = normalizeViewport(viewportWidth, viewportHeight);
  let best = layoutHorizontalBand(normalized, 0, 0, 100, 100, width, height);

  const consider = (candidate: CandidateLayout): void => {
    if (candidate.score > best.score + SCORE_EPSILON) {
      best = candidate;
    }
  };

  consider(layoutVerticalBand(normalized, 0, 0, 100, 100, width, height));

  if (normalized.length >= 3) {
    const partitions = buildTwoBandPartitions(normalized);
    for (const [first, second] of partitions) {
      consider(evaluateTwoRowSplit(first, second, width, height));
    }
    for (const [first, second] of partitions) {
      consider(evaluateTwoColumnSplit(first, second, width, height));
    }
  }

  for (const rect of best.rects) {
    result.set(rect.id, rect);
  }
  return result;
}
