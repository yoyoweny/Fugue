export interface QuantizedSliceTransfer {
  readonly buffer: SharedArrayBuffer | ArrayBuffer;
  readonly count: number;
}

export interface KnnWorkerScanRequest {
  readonly dim: number;
  readonly topK: number;
  readonly queryVector: Float32Array;
  readonly slices: readonly QuantizedSliceTransfer[];
  readonly signal?: AbortSignal;
}

export interface KnnWorkerScanHit {
  chunkRowid: number;
  similarity: number;
}

export interface KnnWorkerPayload {
  id: number;
  dim: number;
  topK: number;
  queryVector: Float32Array;
  slices: readonly QuantizedSliceTransfer[];
}

export interface KnnWorkerMessage {
  id: number;
  ok: boolean;
  rowids?: Float64Array;
  similarities?: Float64Array;
  error?: string;
}
