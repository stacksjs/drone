import type { PickierOptions } from 'pickier'

const config: PickierOptions = {
  format: {
    extensions: ['ts', 'js', 'stx', 'json', 'yaml', 'md'],
    indent: 2,
    quotes: 'single',
    semi: false,
  },

  rules: {
    // TypeScript rules
    noDebugger: 'error',
    noConsole: 'off',
  },

  pluginRules: {
    // Disable regexp rules that cause false positives on route definitions
    'regexp/no-unused-capturing-group': 'off',
    'regexp/optimal-quantifier-concatenation': 'off',
    // Disable style rules that conflict with common patterns or generated code
    'style/brace-style': 'off',
    'style/max-statements-per-line': 'off',
    'style/quotes': 'off',
    'indent': 'off',
    'quotes': 'off',
    // TypeScript rules
    'ts/no-top-level-await': 'off',
    // Console is intentional in this codebase
    'no-console': 'off',
    // Markdown formatting rules relaxed for authored prose; link correctness rules stay active.
    'markdown/heading-increment': 'off',
    'markdown/link-image-style': 'off',
    'markdown/single-title': 'off',
    'markdown/no-multiple-blanks': 'off',
    'markdown/no-emphasis-as-heading': 'off',
    'markdown/fenced-code-language': 'off',
    'markdown/descriptive-link-text': 'off',
    'markdown/table-column-count': 'off',
    'markdown/no-duplicate-heading': 'off',
    'markdown/heading-style': 'off',
    'markdown/blanks-around-headings': 'off',
    'markdown/no-bare-urls': 'off',
    'markdown/reference-links-images': 'off',
    'markdown/link-image-reference-definitions': 'off',
    'markdown/code-fence-style': 'off',
    'markdown/blanks-around-fences': 'off',
    'markdown/blanks-around-lists': 'off',
    'markdown/blanks-around-tables': 'off',
    'markdown/ul-style': 'off',
    'markdown/ul-indent': 'off',
    'markdown/ol-prefix': 'off',
    'markdown/list-indent': 'off',
    // We use string concat readably in some places — preserve dev intent.
    'general/prefer-template': 'off',
    'pickier/prefer-template': 'off',
    // Align with Stacks 0.76 defaults: keep stx correctness/a11y rules active,
    // silence compact-template formatting noise on existing single-line views.
    'stx/require-for-key': 'error',
    'stx/element-newline': 'off',
    'stx/max-attributes-per-line': 'off',
    'stx/html-indent': 'off',
    'stx/padding-line-between-blocks': 'off',
    'stx/html-closing-bracket-spacing': 'off',
    'pickier/no-handrolled-migrations': 'error',
    'pickier/no-inline-route-handlers': 'error',
  },

  ignores: [
    '**/fixtures/**/*.json',
    '**/fixtures/**/*.md',
    '**/fixtures/**/*.yaml',
    '**/fixtures/**/*.yml',
    '**/fixtures/**/*.csv',
    '**/fixtures/**/*.txt',
    '**/fixtures/**/*.toml',
    '**/fixtures/**/*.c',
    '**/fixtures/**/*.cpp',
    '**/fixtures/**/*.py',
    '**/coverage/**',
    '**/temp/**',
    // Build caches and vendored deps — never user-editable source
    '**/cache/**',
    '**/storage/framework/cache/**',
    '**/storage/framework/auto-imports/**',
    '**/storage/framework/defaults/**',
    '**/database/migrations/0000000*.sql',
    '**/database/migrations/178*.sql',
    '**/storage/framework/frontend-dist/**',
    '**/storage/framework/mobile/**',
    '**/storage/framework/server/storage/**',
    '**/.bunpress/**',
    '**/docs/deps/**',
    // Generated scaffolds copied into pantry — out of project control
    '**/pantry/**',
  ],
}

export default config
