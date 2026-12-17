import type { KnnWorkerScanHit, QuantizedSliceTransfer } from './worker-protocol.js';

/**
 * Self-contained CommonJS worker script executed with `{ eval: true }` so it works
 * identically across uncompiled Vitest TypeScript runs, `tsc` ESM builds, and single-file
 * `esbuild` `daemon.mjs` bundles without external worker file resolution.
 */
export const KNN_WORKER_SCRIPT = `
'use strict';
const { parentPort } = require('node:worker_threads');

function isWorse(simA, rowA, simB, rowB) {
  if (simA !== simB) {
    return simA < simB;
  }
  return rowA > rowB;
}

function siftUp(heapSim, heapRow, idx) {
  let i = idx;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (isWorse(heapSim[i], heapRow[i], heapSim[parent], heapRow[parent])) {
      const tmpS = heapSim[i];
      const tmpR = heapRow[i];
      heapSim[i] = heapSim[parent];
      heapRow[i] = heapRow[parent];
      heapSim[parent] = tmpS;
      heapRow[parent] = tmpR;
      i = parent;
    } else {
      break;
    }
  }
}

function siftDown(heapSim, heapRow, size, idx) {
  let i = idx;
  while (true) {
    let worst = i;
    const left = (i << 1) + 1;
    const right = left + 1;
    if (left < size && isWorse(heapSim[left], heapRow[left], heapSim[worst], heapRow[worst])) {
      worst = left;
    }
    if (right < size && isWorse(heapSim[right], heapRow[right], heapSim[worst], heapRow[worst])) {
      worst = right;
    }
    if (worst !== i) {
      const tmpS = heapSim[i];
      const tmpR = heapRow[i];
      heapSim[i] = heapSim[worst];
      heapRow[i] = heapRow[worst];
      heapSim[worst] = tmpS;
      heapRow[worst] = tmpR;
      i = worst;
    } else {
      break;
    }
  }
}

parentPort.on('message', (msg) => {
  try {
    const { id, dim, topK, queryVector, slices } = msg;
    const maxK = Math.max(1, topK | 0);
    const heapSim = new Float64Array(maxK);
    const heapRow = new Float64Array(maxK);
    let heapSize = 0;

    for (let s = 0; s < slices.length; s += 1) {
      const slice = slices[s];
      const count = slice.count | 0;
      if (count <= 0) continue;
      const rowids = new Float64Array(slice.buffer, 0, count);
      const scales = new Float32Array(slice.buffer, count * 8, count);
      const vectors = new Int8Array(slice.buffer, count * 12, count * dim);

      for (let row = 0; row < count; row += 1) {
        const base = row * dim;
        let rawDot = 0;
        for (let d = 0; d < dim; d += 1) {
          rawDot += queryVector[d] * vectors[base + d];
        }
        const dot = rawDot * scales[row];
        if (dot > 1e-6) {
          const sim = dot > 1 ? 1 : dot;
          const rowid = rowids[row];
          if (heapSize < maxK) {
            heapSim[heapSize] = sim;
            heapRow[heapSize] = rowid;
            siftUp(heapSim, heapRow, heapSize);
            heapSize += 1;
          } else if (isWorse(heapSim[0], heapRow[0], sim, rowid)) {
            heapSim[0] = sim;
            heapRow[0] = rowid;
            siftDown(heapSim, heapRow, heapSize, 0);
          }
        }
      }
    }

    const indices = Array.from({ length: heapSize }, (_, idx) => idx);
    indices.sort((a, b) => {
      if (heapSim[b] !== heapSim[a]) {
        return heapSim[b] - heapSim[a];
      }
      return heapRow[a] - heapRow[b];
    });

    const outRowids = new Float64Array(heapSize);
    const outSims = new Float64Array(heapSize);
    for (let i = 0; i < heapSize; i += 1) {
      const src = indices[i];
      outRowids[i] = heapRow[src];
      outSims[i] = heapSim[src];
    }

    parentPort.postMessage(
      { id, ok: true, rowids: outRowids, similarities: outSims },
      [outRowids.buffer, outSims.buffer]
    );
  } catch (err) {
    parentPort.postMessage({
      id: msg && typeof msg.id === 'number' ? msg.id : -1,
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    });
  }
});
`;

/**
 * In-thread Top-K quantized Int8 cosine scan sharing the exact same ranking & tie-break semantics
 * as the worker pool. Used directly for small scopes (< 2,048 vectors) and synchronous callers.
 */
export function scanQuantizedSlicesInThread(
  dim: number,
  queryVector: Float32Array,
  slices: readonly QuantizedSliceTransfer[],
  topK: number
): KnnWorkerScanHit[] {
  if (topK <= 0 || dim <= 0 || slices.length === 0) {
    return [];
  }

  const maxK = Math.max(1, Math.floor(topK));
  const heapSim = new Float64Array(maxK);
  const heapRow = new Float64Array(maxK);
  let heapSize = 0;

  const isWorse = (simA: number, rowA: number, simB: number, rowB: number): boolean =>
    simA !== simB ? simA < simB : rowA > rowB;

  const siftUp = (idx: number): void => {
    let i = idx;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (isWorse(heapSim[i]!, heapRow[i]!, heapSim[parent]!, heapRow[parent]!)) {
        const tmpS = heapSim[i]!;
        const tmpR = heapRow[i]!;
        heapSim[i] = heapSim[parent]!;
        heapRow[i] = heapRow[parent]!;
        heapSim[parent] = tmpS;
        heapRow[parent] = tmpR;
        i = parent;
      } else {
        break;
      }
    }
  };

  const siftDown = (idx: number): void => {
    let i = idx;
    while (true) {
      let worst = i;
      const left = (i << 1) + 1;
      const right = left + 1;
      if (
        left < heapSize &&
        isWorse(heapSim[left]!, heapRow[left]!, heapSim[worst]!, heapRow[worst]!)
      ) {
        worst = left;
      }
      if (
        right < heapSize &&
        isWorse(heapSim[right]!, heapRow[right]!, heapSim[worst]!, heapRow[worst]!)
      ) {
        worst = right;
      }
      if (worst !== i) {
        const tmpS = heapSim[i]!;
        const tmpR = heapRow[i]!;
        heapSim[i] = heapSim[worst]!;
        heapRow[i] = heapRow[worst]!;
        heapSim[worst] = tmpS;
        heapRow[worst] = tmpR;
        i = worst;
      } else {
        break;
      }
    }
  };

  for (const slice of slices) {
    const count = slice.count;
    if (count <= 0) {
      continue;
    }
    const rowids = new Float64Array(slice.buffer, 0, count);
    const scales = new Float32Array(slice.buffer, count * 8, count);
    const vectors = new Int8Array(slice.buffer, count * 12, count * dim);

    for (let row = 0; row < count; row += 1) {
      const base = row * dim;
      let rawDot = 0;
      for (let d = 0; d < dim; d += 1) {
        rawDot += (queryVector[d] ?? 0) * (vectors[base + d] ?? 0);
      }
      const dot = rawDot * (scales[row] ?? 0);
      if (dot > 1e-6) {
        const sim = dot > 1 ? 1 : dot;
        const rowid = rowids[row] ?? 0;
        if (heapSize < maxK) {
          heapSim[heapSize] = sim;
          heapRow[heapSize] = rowid;
          siftUp(heapSize);
          heapSize += 1;
        } else if (isWorse(heapSim[0]!, heapRow[0]!, sim, rowid)) {
          heapSim[0] = sim;
          heapRow[0] = rowid;
          siftDown(0);
        }
      }
    }
  }

  const hits: KnnWorkerScanHit[] = [];
  for (let i = 0; i < heapSize; i += 1) {
    hits.push({
      chunkRowid: heapRow[i] ?? 0,
      similarity: heapSim[i] ?? 0
    });
  }
  hits.sort((a, b) => {
    if (b.similarity !== a.similarity) {
      return b.similarity - a.similarity;
    }
    return a.chunkRowid - b.chunkRowid;
  });
  return hits;
}
