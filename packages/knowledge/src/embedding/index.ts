export {
  cosineSimilarity,
  EmbeddingProviderError,
  embedSingleQuery,
  l2Normalize,
  quantizeInt8,
  type EmbeddingProvider,
  type FetchLike,
  type FetchRequestInit,
  type QuantizedInt8Vector,
  type RerankCandidate,
  type RerankResult,
  type RerankerProvider
} from './types.js';

export {
  HashEmbeddingProvider,
  type HashEmbeddingProviderOptions
} from './local-hash.js';

export {
  GeminiEmbeddingProvider,
  OpenAICompatEmbeddingProvider,
  type GeminiEmbeddingOptions,
  type OpenAICompatEmbeddingOptions
} from './remote-providers.js';

export {
  HttpRerankerProvider,
  type HttpRerankerOptions
} from './reranker.js';
