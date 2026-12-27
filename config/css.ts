import type { CssOptions } from '@stacksjs/ts-css/engine'
import { tailwindPreflight } from '@stacksjs/ts-css/engine'

/**
 * ts-css (utility CSS) — content globs for STX views.
 *
 * `satisfies` rather than a bare object: this was the one config file checked
 * against nothing, so a misspelled key sat here doing nothing at all. `minify`
 * in particular is read by the dev server and decides whether generated CSS is
 * whitespace-formatted, which is not something you notice by looking.
 *
 * @see https://github.com/cwcss/crosswind
 */
export default {
  content: [
    './resources/**/*.{stx,html}',
    './resources/functions/drone/x500/status-ui.ts',
    './storage/framework/defaults/resources/views/**/*.{stx,html}',
    './storage/framework/defaults/resources/components/**/*.{stx,html}',
    './storage/framework/core/error-handling/src/views/**/*.{stx,html}',
  ],
  preflights: [
    tailwindPreflight,
    {
      // Ensure every interactive control gets a high-contrast visible solid focus ring on
      // both dark and light surfaces without inheriting invisible currentColor on bright CTAs.
      getCSS: () => [
        ':root { --focus-ring: #a7f3d0; }',
        '[data-theme="light"] { --focus-ring: #065f46; }',
        '.bg-emerald-950, .bg-emerald-900 { --focus-ring: #d9f99d; }',
        ':is(a, button, input, select, textarea, summary, [tabindex], [role="button"]):focus-visible { outline-style: solid; outline-width: 2px; outline-offset: 2px; outline-color: var(--focus-ring, #a7f3d0); }',
        '@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; } }',
      ].join('\n'),
    },
  ],
  minify: process.env.NODE_ENV === 'production',
} satisfies CssOptions
