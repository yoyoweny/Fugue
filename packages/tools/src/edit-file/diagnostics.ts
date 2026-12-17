import { formatNumberedLines, splitFileLines } from '../utils.js';

function bigramDiceSimilarity(aRaw: string, bRaw: string): number {
  const a = aRaw.trim().slice(0, 200);
  const b = bRaw.trim().slice(0, 200);

  if (a === b) {
    return a.length === 0 ? 0.5 : 1;
  }
  if (a.length === 0 || b.length === 0) {
    return 0;
  }
  if (a.length === 1 || b.length === 1) {
    return a.includes(b) || b.includes(a) ? 0.5 : 0;
  }

  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const gram = a.slice(i, i + 2);
    bigramsA.set(gram, (bigramsA.get(gram) ?? 0) + 1);
  }

  let intersection = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const gram = b.slice(i, i + 2);
    const count = bigramsA.get(gram);
    if (count !== undefined && count > 0) {
      intersection += 1;
      bigramsA.set(gram, count - 1);
    }
  }

  return (2 * intersection) / (a.length - 1 + (b.length - 1));
}

export function buildClosestRegionDiagnostic(
  content: string,
  target: string,
  contextRadius = 20
): { startLine: number; endLine: number; score: number; snippet: string } {
  const fileLines = splitFileLines(content);
  if (fileLines.length === 0) {
    return {
      startLine: 1,
      endLine: 1,
      score: 0,
      snippet: '(file is empty)'
    };
  }

  const targetLines = splitFileLines(target);
  const sampledIndices: number[] = [];
  for (let i = 0; i < targetLines.length; i++) {
    const line = targetLines[i];
    if (line !== undefined && line.trim().length > 0) {
      sampledIndices.push(i);
    }
  }

  // Cap sampled target lines for O(N) responsiveness on huge files.
  const maxSamples = 15;
  const activeIndices: number[] = [];
  if (sampledIndices.length <= maxSamples) {
    activeIndices.push(...sampledIndices);
  } else {
    for (let s = 0; s < maxSamples; s++) {
      const idx = Math.round((s * (sampledIndices.length - 1)) / (maxSamples - 1));
      const targetIdx = sampledIndices[idx];
      if (targetIdx !== undefined) {
        activeIndices.push(targetIdx);
      }
    }
  }

  const windowSize = Math.max(1, Math.min(targetLines.length || 1, fileLines.length));
  let bestStart = 0;
  let bestEnd = windowSize - 1;
  let bestScore = -1;

  if (activeIndices.length > 0) {
    for (let start = 0; start <= fileLines.length - windowSize; start++) {
      let sum = 0;
      for (const relIdx of activeIndices) {
        const targetLine = targetLines[relIdx] ?? '';
        const candidateIdx = Math.min(start + relIdx, fileLines.length - 1);
        const fileLine = fileLines[candidateIdx] ?? '';
        sum += bigramDiceSimilarity(targetLine, fileLine);
      }
      const avgScore = sum / activeIndices.length;
      if (avgScore > bestScore) {
        bestScore = avgScore;
        bestStart = start;
        bestEnd = start + windowSize - 1;
      }
    }

    // Also check single best line match in case line insertions/deletions shifted the block.
    let singleBestLine = 0;
    let singleBestScore = -1;
    for (let i = 0; i < fileLines.length; i++) {
      const fileLine = fileLines[i] ?? '';
      for (const relIdx of activeIndices) {
        const targetLine = targetLines[relIdx] ?? '';
        const score = bigramDiceSimilarity(targetLine, fileLine);
        if (score > singleBestScore) {
          singleBestScore = score;
          singleBestLine = i;
        }
      }
    }

    if (singleBestScore > bestScore * 1.25 && bestScore < 0.35) {
      bestScore = singleBestScore;
      bestStart = singleBestLine;
      bestEnd = singleBestLine;
    }
  } else {
    bestScore = 0;
  }

  const snippetStartIdx = Math.max(0, bestStart - contextRadius);
  const snippetEndIdx = Math.min(fileLines.length - 1, bestEnd + contextRadius);
  const snippetLines = fileLines.slice(snippetStartIdx, snippetEndIdx + 1);

  return {
    startLine: snippetStartIdx + 1,
    endLine: snippetEndIdx + 1,
    score: Math.max(0, bestScore),
    snippet: formatNumberedLines(snippetLines, snippetStartIdx + 1)
  };
}
