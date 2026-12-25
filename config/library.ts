import type { LibraryConfig } from '@stacksjs/types'

/**
 * **Library Configuration**
 *
 * This configuration defines all of your library options. Because Stacks is fully-typed, you
 * may hover any of the options below and the definitions will be provided. In case you
 * have any questions, feel free to reach out via Discord or GitHub Discussions.
 */
export default {
  name: 'drone',
  owner: 'stacksjs',
  repository: 'stacksjs/drone',
  license: 'MIT',
  author: 'Chris Breuer <chris@stacksjs.com>',
  contributors: [],
  defaultLanguage: 'en',
  releaseable: false,

  packages: [
    {
      name: 'drone-fx',
      kind: 'functions',
      description: 'Drone autonomy, simulation, and telemetry helper functions.',
      keywords: ['drone', 'autonomy', 'telemetry', 'typescript'],
      include: ['*.ts'],
      runtime: 'stx',
    },

    {
      name: 'drone-components',
      kind: 'components',
      description: 'Drone operator workspace STX components.',
      keywords: ['drone', 'components', 'stx', 'typescript'],
      prefix: 'drone',
      include: ['*.stx'],
    },

    {
      name: 'drone-elements',
      kind: 'web-components',
      description: 'Drone custom element wrappers.',
      keywords: ['drone', 'custom-elements', 'web-components', 'typescript'],
      prefix: 'drone',
      include: ['*.stx'],
    },
  ],
} satisfies LibraryConfig
