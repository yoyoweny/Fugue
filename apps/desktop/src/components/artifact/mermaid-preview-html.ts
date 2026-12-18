/**
 * Offline self-contained HTML/SVG renderer for Mermaid diagrams (flowchart / sequenceDiagram).
 * Runs inside a sandboxed iframe (`sandbox="allow-scripts"`) with zero external network fetches.
 */
export function buildOfflineMermaidPreviewHtml(mermaidSource: string, dark: boolean): string {
  const bg = dark ? '#141414' : '#ffffff';
  const surface = dark ? '#1f1f1f' : '#f5f5f4';
  const border = dark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.14)';
  const ink = dark ? '#ededed' : '#141414';
  const muted = dark ? '#9a9a9a' : '#666666';
  const accent = dark ? '#8ea2ff' : '#3b49c8';
  const sourceJson = JSON.stringify(mermaidSource);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    min-height: 100%;
    background: ${bg};
    color: ${ink};
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
  }
  #stage {
    min-height: 100vh;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 24px;
    overflow: auto;
  }
  svg {
    max-width: 100%;
    height: auto;
    display: block;
  }
  pre.fallback {
    margin: 0;
    padding: 16px;
    border-radius: 10px;
    background: ${surface};
    color: ${ink};
    font: 12.5px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
    white-space: pre-wrap;
    word-break: break-word;
    max-width: 100%;
  }
</style>
</head>
<body>
<div id="stage"></div>
<script>
(function () {
  const raw = ${sourceJson};
  const stage = document.getElementById('stage');
  const lines = raw.split(/\\r?\\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('%%'));
  const first = (lines[0] || '').toLowerCase();
  const colors = { bg: ${JSON.stringify(bg)}, surface: ${JSON.stringify(surface)}, border: ${JSON.stringify(border)}, ink: ${JSON.stringify(ink)}, muted: ${JSON.stringify(muted)}, accent: ${JSON.stringify(accent)} };
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function cleanLabel(token) {
    const t = token.trim();
    const m = t.match(/^([A-Za-z0-9_.-]+)\\s*(?:\\[\\[([\\s\\S]*?)\\]\\]|\\[([\\s\\S]*?)\\]|\\(\\(([\\s\\S]*?)\\)\\)|\\(([\\s\\S]*?)\\)|\\{([\\s\\S]*?)\\})$/);
    if (m) {
      const id = m[1];
      const lbl = (m[2] || m[3] || m[4] || m[5] || m[6] || id).replace(/^["']|["']$/g, '').trim();
      const shape = m[6] ? 'diamond' : (m[4] || m[5]) ? 'round' : 'rect';
      return { id, label: lbl || id, shape };
    }
    return { id: t, label: t, shape: 'rect' };
  }

  function renderFlowchart() {
    const isLR = /\\b(lr|rl)\\b/i.test(first);
    const nodes = new Map();
    const edges = [];
    const ensureNode = (rawTok) => {
      const parsed = cleanLabel(rawTok);
      const prev = nodes.get(parsed.id);
      if (!prev) {
        nodes.set(parsed.id, { id: parsed.id, label: parsed.label, shape: parsed.shape, inDeg: 0 });
      } else if (parsed.label !== parsed.id && prev.label === prev.id) {
        prev.label = parsed.label;
        prev.shape = parsed.shape;
      }
      return parsed.id;
    };

    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^(subgraph|end|classDef|class|style|linkStyle|click)\\b/i.test(line)) continue;
      const edgeMatch = line.match(/^(.+?)\\s*(?:-->|==>|-.->|---)\\s*(?:\\|([^|]+)\\|\\s*)?(.+?)$/);
      if (edgeMatch) {
        const fromId = ensureNode(edgeMatch[1]);
        const toId = ensureNode(edgeMatch[3]);
        const label = (edgeMatch[2] || '').trim();
        edges.push({ from: fromId, to: toId, label });
        const targetNode = nodes.get(toId);
        if (targetNode) targetNode.inDeg += 1;
      } else {
        const single = cleanLabel(line);
        if (single.id && single.label !== single.id) {
          ensureNode(line);
        }
      }
    }

    if (nodes.size === 0) return false;

    const adj = new Map();
    for (const id of nodes.keys()) adj.set(id, []);
    for (const e of edges) {
      if (adj.has(e.from)) adj.get(e.from).push(e.to);
    }

    const level = new Map();
    const queue = [];
    for (const [id, n] of nodes.entries()) {
      if (n.inDeg === 0) {
        level.set(id, 0);
        queue.push(id);
      }
    }
    if (queue.length === 0) {
      const firstId = nodes.keys().next().value;
      level.set(firstId, 0);
      queue.push(firstId);
    }
    let guard = 0;
    while (queue.length > 0 && guard < 2000) {
      guard += 1;
      const cur = queue.shift();
      const curLvl = level.get(cur) || 0;
      for (const nxt of adj.get(cur) || []) {
        const nextLvl = curLvl + 1;
        if (!level.has(nxt) || (level.get(nxt) < nextLvl && nextLvl < nodes.size + 2)) {
          level.set(nxt, nextLvl);
          queue.push(nxt);
        }
      }
    }
    for (const id of nodes.keys()) {
      if (!level.has(id)) level.set(id, 0);
    }

    const layers = new Map();
    for (const [id, lvl] of level.entries()) {
      if (!layers.has(lvl)) layers.set(lvl, []);
      layers.get(lvl).push(nodes.get(id));
    }

    const nodeW = 168;
    const nodeH = 44;
    const gapMain = 64;
    const gapCross = 28;
    const pad = 32;
    const sortedLvls = Array.from(layers.keys()).sort((a, b) => a - b);
    const pos = new Map();

    let maxCross = 1;
    for (const lvl of sortedLvls) {
      maxCross = Math.max(maxCross, layers.get(lvl).length);
    }

    sortedLvls.forEach((lvl, li) => {
      const row = layers.get(lvl);
      row.forEach((n, idx) => {
        const crossOffset = ((maxCross - row.length) / 2 + idx);
        if (isLR) {
          const x = pad + li * (nodeW + gapMain);
          const y = pad + crossOffset * (nodeH + gapCross);
          pos.set(n.id, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 });
        } else {
          const x = pad + crossOffset * (nodeW + gapCross);
          const y = pad + li * (nodeH + gapMain);
          pos.set(n.id, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 });
        }
      });
    });

    const totalW = isLR
      ? pad * 2 + sortedLvls.length * nodeW + Math.max(0, sortedLvls.length - 1) * gapMain
      : pad * 2 + maxCross * nodeW + Math.max(0, maxCross - 1) * gapCross;
    const totalH = isLR
      ? pad * 2 + maxCross * nodeH + Math.max(0, maxCross - 1) * gapCross
      : pad * 2 + sortedLvls.length * nodeH + Math.max(0, sortedLvls.length - 1) * gapMain;

    const svgEdges = edges.map((e) => {
      const a = pos.get(e.from);
      const b = pos.get(e.to);
      if (!a || !b) return '';
      const x1 = isLR ? a.x + nodeW : a.cx;
      const y1 = isLR ? a.cy : a.y + nodeH;
      const x2 = isLR ? b.x : b.cx;
      const y2 = isLR ? b.cy : b.y;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const d = isLR
        ? 'M' + x1 + ',' + y1 + ' C' + mx + ',' + y1 + ' ' + mx + ',' + y2 + ' ' + x2 + ',' + y2
        : 'M' + x1 + ',' + y1 + ' C' + x1 + ',' + my + ' ' + x2 + ',' + my + ' ' + x2 + ',' + y2;
      const lbl = e.label
        ? '<rect x="' + (mx - 38) + '" y="' + (my - 10) + '" width="76" height="20" rx="5" fill="' + colors.bg + '" /><text x="' + mx + '" y="' + (my + 4) + '" text-anchor="middle" font-size="11" fill="' + colors.muted + '">' + esc(e.label.slice(0, 18)) + '</text>'
        : '';
      return '<path d="' + d + '" fill="none" stroke="' + colors.muted + '" stroke-width="1.5" marker-end="url(#fg-arrow)" />' + lbl;
    }).join('');

    const svgNodes = Array.from(nodes.values()).map((n) => {
      const p = pos.get(n.id);
      if (!p) return '';
      const rx = n.shape === 'round' ? 22 : 10;
      const text = n.label.length > 22 ? n.label.slice(0, 21) + '…' : n.label;
      return '<g><rect x="' + p.x + '" y="' + p.y + '" width="' + nodeW + '" height="' + nodeH + '" rx="' + rx + '" fill="' + colors.surface + '" stroke="' + colors.border + '" stroke-width="1.25" /><text x="' + p.cx + '" y="' + (p.cy + 4) + '" text-anchor="middle" font-size="12.5" font-weight="500" fill="' + colors.ink + '">' + esc(text) + '</text></g>';
    }).join('');

    stage.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + totalW + ' ' + totalH + '" width="' + totalW + '" height="' + totalH + '"><defs><marker id="fg-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="' + colors.muted + '" /></marker></defs>' + svgEdges + svgNodes + '</svg>';
    return true;
  }

  function renderSequence() {
    const participants = [];
    const addP = (name) => {
      const clean = name.trim();
      if (clean && !participants.includes(clean)) participants.push(clean);
    };
    const messages = [];
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i];
      const pMatch = line.match(/^(?:participant|actor)\\s+([^\\s]+)(?:\\s+as\\s+(.+))?$/i);
      if (pMatch) {
        addP(pMatch[1]);
        continue;
      }
      const mMatch = line.match(/^([^:-]+?)\\s*(->>|-->>|->|-->)\\s*([^:]+?)\\s*:\\s*(.+)$/);
      if (mMatch) {
        addP(mMatch[1]);
        addP(mMatch[3]);
        messages.push({ from: mMatch[1].trim(), to: mMatch[3].trim(), dashed: mMatch[2].startsWith('--'), text: mMatch[4].trim() });
      }
    }
    if (participants.length === 0) return false;
    const colW = 168;
    const pad = 28;
    const topH = 44;
    const rowH = 44;
    const totalW = pad * 2 + participants.length * colW;
    const totalH = pad * 2 + topH + Math.max(1, messages.length) * rowH + 20;
    const xOf = (name) => pad + participants.indexOf(name) * colW + colW / 2;

    const lifeSvg = participants.map((p) => {
      const x = xOf(p);
      return '<rect x="' + (x - 62) + '" y="' + pad + '" width="124" height="34" rx="8" fill="' + colors.surface + '" stroke="' + colors.border + '" stroke-width="1.2" />' +
        '<text x="' + x + '" y="' + (pad + 21) + '" text-anchor="middle" font-size="12.5" font-weight="600" fill="' + colors.ink + '">' + esc(p.slice(0, 16)) + '</text>' +
        '<line x1="' + x + '" y1="' + (pad + 34) + '" x2="' + x + '" y2="' + (totalH - pad) + '" stroke="' + colors.border + '" stroke-dasharray="4 4" />';
    }).join('');

    const msgSvg = messages.map((m, idx) => {
      const x1 = xOf(m.from);
      const x2 = xOf(m.to);
      const y = pad + topH + 24 + idx * rowH;
      const mx = (x1 + x2) / 2;
      const dash = m.dashed ? ' stroke-dasharray="5 3"' : '';
      return '<line x1="' + x1 + '" y1="' + y + '" x2="' + x2 + '" y2="' + y + '" stroke="' + colors.accent + '" stroke-width="1.5"' + dash + ' marker-end="url(#fg-seq-arrow)" />' +
        '<text x="' + mx + '" y="' + (y - 7) + '" text-anchor="middle" font-size="11.5" fill="' + colors.ink + '">' + esc(m.text.slice(0, 36)) + '</text>';
    }).join('');

    stage.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + totalW + ' ' + totalH + '" width="' + totalW + '" height="' + totalH + '"><defs><marker id="fg-seq-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="' + colors.accent + '" /></marker></defs>' + lifeSvg + msgSvg + '</svg>';
    return true;
  }

  let ok = false;
  if (first.startsWith('sequencediagram')) {
    ok = renderSequence();
  } else if (first.startsWith('graph') || first.startsWith('flowchart') || first.startsWith('statediagram')) {
    ok = renderFlowchart();
  }
  if (!ok) {
    const pre = document.createElement('pre');
    pre.className = 'fallback';
    pre.textContent = raw;
    stage.appendChild(pre);
  }
})();
</script>
</body>
</html>`;
}
