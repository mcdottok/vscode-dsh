// Only resolved, opaque color literals can cross into the isolated stylesheet.
// Do not interpolate arbitrary VS Code theme values or CSS declarations in srcdoc.
export function frameTheme(): string {
  const style = getComputedStyle(document.body)
  const color = (name: string, fallback: string): string => {
    const value = style.getPropertyValue(name).trim()
    return /^(?:#[\da-f]{3}(?:[\da-f]{3})?|rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\))$/iu.test(value)
      ? value
      : fallback
  }
  return `
:root {
  --dsw-alias-bg-base: Canvas;
  --dsw-alias-bg-layer-1: light-dark(Canvas, color-mix(in srgb, CanvasText 6%, Canvas));
  --dsw-alias-bg-layer-2: light-dark(Canvas, color-mix(in srgb, CanvasText 9%, Canvas));
  --dsw-alias-bg-layer-3: light-dark(Canvas, color-mix(in srgb, CanvasText 13%, Canvas));
  --dsw-alias-bg-mask-1: light-dark(color-mix(in srgb, CanvasText 24%, transparent), color-mix(in srgb, Canvas 50%, transparent));
  --dsw-alias-bg-overlay: var(--dsw-alias-bg-layer-3);
  --dsw-alias-label-primary: CanvasText;
  --dsw-alias-label-primary-foreground: Canvas;
  --dsw-alias-label-secondary: color-mix(in srgb, CanvasText 76%, Canvas);
  --dsw-alias-label-tertiary: color-mix(in srgb, CanvasText 62%, Canvas);
  --dsw-alias-label-caption: var(--dsw-alias-label-tertiary);
  --dsw-alias-border-l1: color-mix(in srgb, CanvasText 13%, transparent);
  --dsw-alias-border-l2: color-mix(in srgb, CanvasText 21%, transparent);
  --dsw-alias-border-l3: color-mix(in srgb, CanvasText 32%, transparent);
  --dsw-alias-interactive-bg-hover: color-mix(in srgb, CanvasText 8%, transparent);
  --dsw-alias-interactive-bg-active: color-mix(in srgb, CanvasText 15%, transparent);
  --dsw-alias-interactive-bg-hover-solid: color-mix(in srgb, CanvasText 10%, Canvas);
  --dsw-alias-interactive-bg-hover-danger: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);
  --dsw-alias-bg-hover: var(--dsw-alias-interactive-bg-hover);
  --dsw-alias-button-primary-fill: CanvasText;
  --dsw-alias-button-primary-hover: var(--dsw-alias-label-secondary);
  --dsw-alias-button-primary-dimmed: var(--dsw-alias-interactive-bg-hover-solid);
  --dsw-alias-brand-primary: CanvasText;
  --dsw-alias-state-business-primary: ${color('--dsh-accent', 'LinkText')};
  --dsw-static-deepseek-400: LinkText;
  --dsw-static-deepseek-450: LinkText;
  --dsw-alias-state-error-primary: ${color('--dsh-danger', 'CanvasText')};
  --dsw-alias-state-success-primary: ${color('--dsh-success', 'CanvasText')};
  --dsw-alias-state-warn-primary: ${color('--dsh-warning', 'CanvasText')};
  --dsw-alias-state-warn-label: var(--dsw-alias-state-warn-primary);
  --dsw-alias-markdown-code-block: var(--dsw-alias-interactive-bg-hover-solid);
  --dsw-alias-markdown-inline-code: var(--dsw-alias-interactive-bg-hover);
  --dsw-shadow-lv3: 0 12px 40px var(--dsw-alias-bg-mask-1);
  --dsw-mask-blur: blur(4px);
}
`
}
