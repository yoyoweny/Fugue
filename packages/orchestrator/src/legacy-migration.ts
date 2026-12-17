export {
  extractLastUserPromptFromRequestSnapshot,
  extractTextFromRequestMessageContent,
  migrateAndPruneLegacyEventDeltas,
  reconstructLegacyChatItemsFromEvents,
  type LegacyDeltaMigrationSummary
} from './legacy-migration/index.js';
