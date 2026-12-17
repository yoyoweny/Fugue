import {
  isBlockedSensitiveKbPath,
  registerKbIngestRpcMethods,
  type KbRpcRegistrationContext
} from './kb-ingest-rpc.js';
import { registerKbQueryAndConfigRpcMethods } from './kb-query-rpc.js';

export { isBlockedSensitiveKbPath, type KbRpcRegistrationContext };

export function registerKnowledgeBaseRpcMethods(ctx: KbRpcRegistrationContext): void {
  registerKbQueryAndConfigRpcMethods(ctx);
  registerKbIngestRpcMethods(ctx);
}
