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
    './resources/views/**/*.{stx,html}',
    './resources/**/*.{stx,html}',
    './storage/framework/defaults/resources/views/**/*.{stx,html}',
    './storage/framework/defaults/resources/components/**/*.{stx,html}',
    './storage/framework/core/error-handling/src/views/**/*.{stx,html}',
  ],
  preflights: [
    tailwindPreflight,
    {
      // Ensure every interactive control gets a visible solid focus ring without requiring
      // manual `focus-visible:outline-solid` alongside every `focus-visible:outline-*` color/width.
      getCSS: () => ':is(a, button, input, select, textarea, summary, [tabindex], [role="button"]):focus-visible { outline-style: solid; outline-width: 2px; outline-offset: 2px; }',
    },
  ],
  minify: process.env.NODE_ENV === 'production',
} satisfies CssOptions
