export {
  DirectoryGrantStore,
  extractToolTargetPaths,
  findMatchingDirectoryGrant,
  isPathWithinDirectoryScope,
  normalizeDirectoryScope,
  SessionDirectoryGrants,
  type DirectoryGrantOptions,
  type DirectoryGrantStoreOptions,
  type DirectoryScopeMatchOptions
} from './directory-grants.js';

export {
  buildToolPermissionRuleKey,
  buildToolPermissionRuleKeys,
  evaluateToolPermission
} from './policy-engine.js';

export {
  classifyShellCommandSafety,
  isHighRiskShellForDirectoryGrant
} from './risk-classifier.js';

export {
  extractCommandPrefixFromTokens,
  hasRemoteDownloadPipedToInterpreter,
  parseShellSegments,
  stripSafeRedirectionsAndInspect,
  tokenizeSegment
} from './shell-parser.js';

export type {
  ClassifyShellCommandOptions,
  EvaluateToolPermissionInput,
  ParsedShellSegments,
  RedirectionScanResult,
  SegmentOperator,
  ShellCommandSafetyClassification,
  ToolPermissionEvaluation
} from './types.js';
