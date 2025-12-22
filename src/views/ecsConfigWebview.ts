import * as vscode from 'vscode';
import type { EcsLastFetchSnapshot } from '../services/ecsService';

function escapeHtml(text: string): string {
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

type TypeCounts = {
    object: number;
    array: number;
    string: number;
    number: number;
    boolean: number;
    nullish: number;
};

function classify(value: unknown): keyof TypeCounts {
    if (value === null || value === undefined) return 'nullish';
    if (Array.isArray(value)) return 'array';
    const t = typeof value;
    if (t === 'string') return 'string';
    if (t === 'number') return 'number';
    if (t === 'boolean') return 'boolean';
    return 'object';
}

function countTypesDeep(value: unknown, counts: TypeCounts): void {
    const kind = classify(value);
    counts[kind] += 1;

    if (Array.isArray(value)) {
        for (const item of value) {
            countTypesDeep(item, counts);
        }
        return;
    }

    if (value && typeof value === 'object') {
        for (const v of Object.values(value as Record<string, unknown>)) {
            countTypesDeep(v, counts);
        }
    }
}

function safeStringify(value: unknown): string {
    const seen = new WeakSet<object>();
    return JSON.stringify(value, (k, v) => {
        if (v && typeof v === 'object') {
            if (seen.has(v)) return '[Circular]';
            seen.add(v);
        }
        return v;
    }, 2);
}

function formatScalar(value: unknown): { text: string; cssClass: string } {
    if (value === null) return { text: 'null', cssClass: 'v-null' };
    if (value === undefined) return { text: 'undefined', cssClass: 'v-null' };
    if (typeof value === 'boolean') return { text: value ? 'true' : 'false', cssClass: value ? 'v-bool-true' : 'v-bool-false' };
    if (typeof value === 'number') return { text: String(value), cssClass: 'v-number' };
    if (typeof value === 'string') {
        const trimmed = value.length > 400 ? `${value.slice(0, 400)}…` : value;
        return { text: trimmed, cssClass: 'v-string' };
    }
    return { text: '', cssClass: 'v-string' };
}

function buildBars(counts: TypeCounts): { label: string; value: number }[] {
    return [
        { label: 'object', value: counts.object },
        { label: 'array', value: counts.array },
        { label: 'string', value: counts.string },
        { label: 'number', value: counts.number },
        { label: 'boolean', value: counts.boolean },
        { label: 'null/undef', value: counts.nullish }
    ];
}

function analyzeSnapshot(snapshot: EcsLastFetchSnapshot) {
    const root = snapshot.configuration as Record<string, unknown>;
    const namespaces = Object.keys(root).sort();

    const counts: TypeCounts = {
        object: 0,
        array: 0,
        string: 0,
        number: 0,
        boolean: 0,
        nullish: 0
    };
    countTypesDeep(root, counts);

    const namespaceStats = namespaces.map(ns => {
        const obj = root[ns];
        const keys = obj && typeof obj === 'object' && !Array.isArray(obj)
            ? Object.keys(obj as Record<string, unknown>).sort()
            : [];
        return {
            namespace: ns,
            topLevelKeys: keys,
            kind: classify(obj)
        };
    });

    return { namespaces, counts, namespaceStats };
}

function renderValueCell(value: unknown): string {
    const kind = classify(value);
    if (kind === 'object' || kind === 'array') {
        const json = safeStringify(value);
        const truncated = json.length > 2000 ? `${json.slice(0, 2000)}\n… (truncated)` : json;
        return `<details class="json-details"><summary><span class="pill">${kind}</span><span class="muted"> ${escapeHtml(kind === 'array' ? `${Array.isArray(value) ? value.length : 0} items` : 'expand')}</span></summary><pre class="json">${escapeHtml(truncated)}</pre></details>`;
    }

    const scalar = formatScalar(value);
    return `<span class="${scalar.cssClass}">${escapeHtml(scalar.text)}</span>`;
}

export function openEcsConfigWebview(context: vscode.ExtensionContext, snapshot: EcsLastFetchSnapshot): void {
    const panel = vscode.window.createWebviewPanel(
        'micy.ecsConfig',
        'ECS Config',
        vscode.ViewColumn.Active,
        {
            enableScripts: true,
            retainContextWhenHidden: true
        }
    );

    const nonce = String(Math.random()).slice(2);
    const { namespaces, counts, namespaceStats } = analyzeSnapshot(snapshot);

    const bars = buildBars(counts);
    const maxBar = Math.max(1, ...bars.map(b => b.value));

    const headerTitle = `ECS Config — ${snapshot.agents.join(', ')}`;

    const namespacesHtml = namespaceStats.map(ns => {
        const root = snapshot.configuration as Record<string, unknown>;
        const value = root[ns.namespace];

        let rowsHtml = '';
        if (value && typeof value === 'object' && !Array.isArray(value)) {
            const rec = value as Record<string, unknown>;
            rowsHtml = ns.topLevelKeys.map(k => {
                const v = rec[k];
                return `<tr><td class="k">${escapeHtml(k)}</td><td class="v">${renderValueCell(v)}</td></tr>`;
            }).join('');
        } else {
            rowsHtml = `<tr><td class="k">(value)</td><td class="v">${renderValueCell(value)}</td></tr>`;
        }

        return `
<section class="card namespace" data-ns="${escapeHtml(ns.namespace.toLowerCase())}">
  <div class="card-header">
    <div>
      <div class="ns-title">${escapeHtml(ns.namespace)}</div>
      <div class="muted">Type: ${escapeHtml(ns.kind)} · Keys: ${ns.topLevelKeys.length}</div>
    </div>
    <button class="btn" data-action="toggle" data-target="ns-${escapeHtml(ns.namespace)}">Collapse</button>
  </div>
  <div class="card-body" id="ns-${escapeHtml(ns.namespace)}">
    <table class="kv"><tbody>${rowsHtml}</tbody></table>
  </div>
</section>`;
    }).join('\n');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${panel.webview.cspSource} data:; style-src ${panel.webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(headerTitle)}</title>
  <style>
    :root {
      color-scheme: light dark;
    }
    body {
      padding: 16px;
      color: var(--vscode-foreground);
      background: var(--vscode-editor-background);
      font: var(--vscode-font-weight) var(--vscode-font-size) / 1.5 var(--vscode-font-family);
    }
    .row { display: flex; gap: 12px; flex-wrap: wrap; }
    .topbar {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
    }
    h1 { font-size: 18px; margin: 0 0 4px 0; }
    .muted { color: var(--vscode-descriptionForeground); }

    .card {
      border: 1px solid var(--vscode-panel-border);
      border-radius: 10px;
      background: var(--vscode-editor-background);
    }
    .card-header {
      padding: 12px 12px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      border-bottom: 1px solid var(--vscode-panel-border);
    }
    .card-body { padding: 12px; }

    .btn {
      background: transparent;
      color: var(--vscode-textLink-foreground);
      border: 1px solid var(--vscode-textLink-foreground);
      border-radius: 8px;
      padding: 6px 10px;
      cursor: pointer;
      user-select: none;
    }
    .btn:hover { opacity: 0.9; }

    .summary {
      display: grid;
      grid-template-columns: repeat(3, minmax(180px, 1fr));
      gap: 12px;
      margin: 12px 0 16px 0;
    }
    @media (max-width: 900px) {
      .summary { grid-template-columns: 1fr; }
    }
    .metric {
      padding: 12px;
    }
    .metric .label { color: var(--vscode-descriptionForeground); font-size: 12px; }
    .metric .value { font-size: 18px; font-weight: 600; }

    .chart {
      padding: 12px;
    }
    .bars { display: grid; gap: 6px; margin-top: 8px; }
    .bar-row { display: grid; grid-template-columns: 80px 1fr 70px; gap: 8px; align-items: center; }
    .bar {
      height: 10px;
      border-radius: 999px;
      background: var(--vscode-editorWidget-border);
      overflow: hidden;
    }
    .bar > div {
      height: 100%;
      background: var(--vscode-textLink-foreground);
      opacity: 0.75;
    }

    .search {
      display: flex;
      gap: 10px;
      align-items: center;
      margin: 10px 0 14px 0;
    }
    input[type="text"] {
      flex: 1;
      background: var(--vscode-input-background);
      color: var(--vscode-input-foreground);
      border: 1px solid var(--vscode-input-border);
      border-radius: 8px;
      padding: 8px 10px;
      outline: none;
    }

    .namespace { margin-bottom: 12px; }
    .ns-title { font-size: 14px; font-weight: 600; }

    table.kv {
      width: 100%;
      border-collapse: collapse;
    }
    table.kv td {
      border-top: 1px solid var(--vscode-panel-border);
      padding: 8px 6px;
      vertical-align: top;
    }
    table.kv tr:first-child td { border-top: none; }
    td.k {
      width: 240px;
      max-width: 240px;
      word-break: break-word;
      color: var(--vscode-textPreformat-foreground);
      font-family: var(--vscode-editor-font-family);
    }
    td.v {
      word-break: break-word;
    }

    .pill {
      display: inline-block;
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 999px;
      border: 1px solid var(--vscode-panel-border);
      color: var(--vscode-descriptionForeground);
      margin-right: 6px;
    }

    .v-string { color: var(--vscode-editor-foreground); }
    .v-number { color: var(--vscode-charts-blue); }
    .v-null { color: var(--vscode-descriptionForeground); }
    .v-bool-true { color: var(--vscode-charts-green); font-weight: 600; }
    .v-bool-false { color: var(--vscode-charts-red); font-weight: 600; }

    .json-details summary { cursor: pointer; }
    pre.json {
      margin: 8px 0 0 0;
      padding: 10px;
      border-radius: 8px;
      border: 1px solid var(--vscode-panel-border);
      background: var(--vscode-textBlockQuote-background);
      overflow: auto;
      max-height: 420px;
      font-family: var(--vscode-editor-font-family);
      font-size: var(--vscode-editor-font-size);
      line-height: 1.4;
      color: var(--vscode-editor-foreground);
    }

    .hidden { display: none !important; }
  </style>
</head>
<body>
  <div class="topbar">
    <div>
      <h1>${escapeHtml(headerTitle)}</h1>
      <div class="muted">
        Domain: ${escapeHtml(snapshot.domain)} · Client: ${escapeHtml(snapshot.client)}<br />
        Fetched: ${escapeHtml(snapshot.fetchedAtIso)} · ETag: ${escapeHtml(snapshot.etag || '(none)')}
      </div>
    </div>
    <div style="min-width: 220px; text-align: right;" class="muted">
      Total namespaces: <b>${namespaces.length}</b>
    </div>
  </div>

  <div class="summary">
    <div class="card metric">
      <div class="label">Namespaces</div>
      <div class="value">${namespaces.length}</div>
      <div class="muted">Top-level sections in ECS config</div>
    </div>
    <div class="card metric">
      <div class="label">Agents</div>
      <div class="value">${escapeHtml(snapshot.agents.join(', '))}</div>
      <div class="muted">Scope used for this fetch</div>
    </div>
    <div class="card chart">
      <div class="label">Payload composition</div>
      <div class="muted">Counts by JSON value type</div>
      <div class="bars">
        ${bars.map(b => {
            const pct = Math.round((b.value / maxBar) * 100);
            return `<div class="bar-row"><div class="muted">${escapeHtml(b.label)}</div><div class="bar"><div style="width:${pct}%"></div></div><div class="muted" style="text-align:right">${b.value}</div></div>`;
        }).join('')}
      </div>
    </div>
  </div>

  <div class="search">
    <input id="q" type="text" placeholder="Search namespaces/keys/values…" />
    <button class="btn" id="expandAll">Expand all</button>
    <button class="btn" id="collapseAll">Collapse all</button>
  </div>

  <div id="content">
    ${namespacesHtml}
  </div>

  <script nonce="${nonce}">
    const q = document.getElementById('q');
    const content = document.getElementById('content');

    function toggleCard(targetId, force) {
      const el = document.getElementById(targetId);
      if (!el) return;
      const isHidden = el.classList.contains('hidden');
      const nextHidden = (force === undefined) ? !isHidden : !force;
      el.classList.toggle('hidden', nextHidden);
    }

    content.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-action="toggle"]');
      if (!btn) return;
      const id = btn.getAttribute('data-target');
      const el = document.getElementById(id);
      if (!el) return;
      const willShow = el.classList.contains('hidden');
      el.classList.toggle('hidden');
      btn.textContent = willShow ? 'Collapse' : 'Expand';
    });

    function setAll(expand) {
      const bodies = document.querySelectorAll('.card-body');
      bodies.forEach(el => el.classList.toggle('hidden', !expand));
      const buttons = document.querySelectorAll('button[data-action="toggle"]');
      buttons.forEach(b => b.textContent = expand ? 'Collapse' : 'Expand');
    }

    document.getElementById('expandAll').addEventListener('click', () => setAll(true));
    document.getElementById('collapseAll').addEventListener('click', () => setAll(false));

    function normalize(s) { return (s || '').toLowerCase(); }

    function filter() {
      const term = normalize(q.value).trim();
      const cards = document.querySelectorAll('section.namespace');
      if (!term) {
        cards.forEach(c => c.classList.remove('hidden'));
        return;
      }
      cards.forEach(c => {
        const text = normalize(c.innerText);
        c.classList.toggle('hidden', !text.includes(term));
      });
    }

    q.addEventListener('input', filter);
  </script>
</body>
</html>`;

    panel.webview.html = html;
}
