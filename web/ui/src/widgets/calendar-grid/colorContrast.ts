export type ContrastTone = 'dark' | 'light';

function linearizeChannel(channel: number): number {
  const srgb = channel / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(r: number, g: number, b: number): number {
  return (
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b)
  );
}

const DARK_FG_LUMINANCE = relativeLuminance(24, 24, 37);
const LIGHT_FG_LUMINANCE = 1;

function contrastRatio(lumA: number, lumB: number): number {
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function parseRgbColor(input: string): readonly [number, number, number] | null {
  const trimmed = input.trim();
  const hexMatch = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(trimmed);
  if (hexMatch) {
    const raw = hexMatch[1] ?? '';
    if (raw.length === 3 || raw.length === 4) {
      return [
        parseInt(raw.charAt(0) + raw.charAt(0), 16),
        parseInt(raw.charAt(1) + raw.charAt(1), 16),
        parseInt(raw.charAt(2) + raw.charAt(2), 16),
      ];
    }
    return [
      parseInt(raw.slice(0, 2), 16),
      parseInt(raw.slice(2, 4), 16),
      parseInt(raw.slice(4, 6), 16),
    ];
  }
  const rgbMatch =
    /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+[\d.]+%?)?\s*\)$/i.exec(
      trimmed,
    );
  if (rgbMatch) {
    const clamp = (n: number) => Math.max(0, Math.min(255, n));
    return [
      clamp(Number(rgbMatch[1])),
      clamp(Number(rgbMatch[2])),
      clamp(Number(rgbMatch[3])),
    ];
  }
  return null;
}

/**
 * Picks `'dark'` or `'light'` foreground polarity for maximum WCAG 2.1 contrast
 * against a dynamic hex or rgb/rgba background color. Returns `undefined` when
 * no custom color is supplied or the string cannot be parsed.
 */
export function getContrastTone(color?: string): ContrastTone | undefined {
  if (!color) return undefined;
  const rgb = parseRgbColor(color);
  if (!rgb) return undefined;
  const bgLum = relativeLuminance(rgb[0], rgb[1], rgb[2]);
  return contrastRatio(bgLum, DARK_FG_LUMINANCE) >= contrastRatio(bgLum, LIGHT_FG_LUMINANCE)
    ? 'dark'
    : 'light';
}
