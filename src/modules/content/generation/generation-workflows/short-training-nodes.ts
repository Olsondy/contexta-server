export const shortTrainingWorkflowNodes = [
  {
    nodeKey: 'lexical',
    dependsOn: [],
    produces: ['lexical.v1'],
    optional: false,
  },
  {
    nodeKey: 'reading-assets',
    dependsOn: ['lexical'],
    produces: ['pronunciation.v1', 'related-vocabulary.v1', 'anchor-reading.v1'],
    optional: false,
  },
  {
    nodeKey: 'practice-set',
    dependsOn: ['lexical', 'reading-assets'],
    produces: ['practice-set.v1'],
    optional: false,
  },
  {
    nodeKey: 'deep-analysis',
    dependsOn: ['practice-set'],
    produces: ['deep-analysis.v1'],
    optional: false,
  },
  {
    nodeKey: 'morphology',
    dependsOn: ['lexical'],
    produces: ['morphology.v1'],
    optional: true,
  },
  {
    nodeKey: 'memory-strategy',
    dependsOn: ['lexical', 'practice-set'],
    produces: ['memory-strategy.v1'],
    optional: true,
  },
] as const
