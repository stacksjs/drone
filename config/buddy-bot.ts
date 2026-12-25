import type { BuddyBotConfig } from '@stacksjs/types'

/**
 * buddy-bot is the one dependency bot a Stacks app runs.
 *
 * `.github/workflows/buddy-bot.yml` is what drives it: twice-daily patch checks
 * (03:00 and 15:00 UTC), a dashboard refresh 15 minutes later, and a daily
 * 04:00 UTC pass that closes pull requests whose bump already landed. Nothing
 * else should be opening dependency pull requests here - two bots proposing
 * the same bump is stacksjs/stacks#2574, and it costs a full CI matrix per
 * duplicate.
 */
export default {
  repository: {
    provider: 'github',
    // In Actions this is already the account or organization the repository
    // lives under, which is the only place the workflow above runs. Replace the
    // fallback if you also run buddy-bot locally.
    owner: process.env.GITHUB_REPOSITORY_OWNER || 'stacksjs',
    name: 'drone',
    // token: process.env.BUDDY_BOT_TOKEN,
  },

  dashboard: {
    enabled: true,
    title: 'Dependency Dashboard',
  },

  workflows: {
    enabled: true,
    outputDir: '.github/workflows',
    templates: {
      daily: true,
      weekly: true,
      monthly: true,
    },
    custom: [],
  },

  packages: {
    strategy: 'patch',
    ignore: [
      // Exact-pinned and source-tarball dependencies are qualified manually per
      // docs/dependency-source-releases.md rather than auto-bumped.
      'tuf-js',
      '@stacksjs/stx',
      '@stacksjs/bunpress',
      'ts-images',
      '@tufjs/canonical-json',
      '@tufjs/models',
    ],
    ignorePaths: [],
  },

  verbose: false,
} satisfies BuddyBotConfig
