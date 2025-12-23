import * as vscode from 'vscode';
import * as path from 'path';
import {
    listPullRequestsAcrossProjects,
    type AdoPullRequestRef,
    type AdoPullRequestListOptions
} from './adoPrSearchService';

export interface PrSemanticIndexBuildOptions extends AdoPullRequestListOptions {
    /** Embedding model id. Defaults to a small, good general-purpose sentence embedding model. */
    modelId?: string;

    /** Optional progress callback for UI updates (e.g., progress bar / chat progress). */
    onProgress?: (update: PrSemanticIndexBuildProgress) => void;
}

export interface PrSemanticIndexBuildProgress {
    phase: 'init' | 'fetch' | 'embed' | 'write' | 'done';
    message: string;
    percent?: number; // 0..100
    current?: number;
    total?: number;
}

export interface PrSemanticSearchOptions {
    topK?: number;
}

export interface PrSemanticHit {
    pr: AdoPullRequestRef;
    score: number;
}

interface PrSemanticIndexFile {
    version: 1;
    modelId: string;
    dims?: number;
    createdAtUtc: string;
    updatedAtUtc: string;
    prs: Array<{ pr: AdoPullRequestRef; embedding: number[] }>;
}

export interface PrSemanticIndexSnapshot {
    modelId: string;
    createdAtUtc: string;
    updatedAtUtc: string;
    count: number;
    prs: AdoPullRequestRef[];
}

const INDEX_FILE_NAME = 'prSemanticIndex.v1.json';
let cachedEmbedder: ((text: string) => Promise<{ vector: number[]; dims: number }>) | null = null;
let cachedModelId: string | null = null;

function getIndexPath(context: vscode.ExtensionContext): string {
    return path.join(context.globalStorageUri.fsPath, INDEX_FILE_NAME);
}

async function ensureDir(uri: vscode.Uri): Promise<void> {
    await vscode.workspace.fs.createDirectory(uri);
}

function cosineSimilarity(a: number[], b: number[]): number {
    const n = Math.min(a.length, b.length);
    if (!n) return 0;
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < n; i++) {
        const av = a[i];
        const bv = b[i];
        dot += av * bv;
        na += av * av;
        nb += bv * bv;
    }
    const denom = Math.sqrt(na) * Math.sqrt(nb);
    return denom ? dot / denom : 0;
}

async function getEmbedder(context: vscode.ExtensionContext, modelId: string): Promise<(text: string) => Promise<{ vector: number[]; dims: number }>> {
    if (cachedEmbedder && cachedModelId === modelId) return cachedEmbedder;

    // transformers.js is ESM; use dynamic import from our CommonJS extension bundle.
    const { pipeline, env } = await import('@xenova/transformers');

    // Put the model/cache into VS Code global storage so first-run downloads succeed.
    await ensureDir(context.globalStorageUri);
    const cacheDir = path.join(context.globalStorageUri.fsPath, 'transformers-cache');
    await vscode.workspace.fs.createDirectory(vscode.Uri.file(cacheDir));

    // Configure transformers.js to use our cache.
    // NOTE: `env.cacheDir` is the supported knob; `TRANSFORMERS_CACHE` is a best-effort fallback.
    env.cacheDir = cacheDir;
    process.env.TRANSFORMERS_CACHE = cacheDir;

    const extractor = await pipeline('feature-extraction', modelId);

    const embed = async (text: string) => {
        const input = (text || '').trim();
        // Empty text -> empty embedding (caller should handle).
        if (!input) return { vector: [], dims: 0 };

        // Mean pool + normalize gives a stable sentence embedding.
        // The pipeline returns a Tensor-like object with `data` and `dims`.
        const output: any = await extractor(input, { pooling: 'mean', normalize: true });
        const data: Float32Array | number[] = output?.data;
        const dims: number[] = output?.dims;
        const vector = Array.from(data ?? []);
        const d = Array.isArray(dims) && typeof dims[dims.length - 1] === 'number' ? dims[dims.length - 1] : vector.length;
        return { vector, dims: d };
    };

    cachedEmbedder = embed;
    cachedModelId = modelId;
    return embed;
}

async function readIndexFile(context: vscode.ExtensionContext): Promise<PrSemanticIndexFile | null> {
    try {
        const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(getIndexPath(context)));
        const text = Buffer.from(bytes).toString('utf8');
        const parsed = JSON.parse(text) as PrSemanticIndexFile;
        if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.prs) || typeof parsed.modelId !== 'string') return null;
        return parsed;
    } catch {
        return null;
    }
}

export async function getPrSemanticIndexSnapshot(context: vscode.ExtensionContext): Promise<PrSemanticIndexSnapshot | null> {
    const idx = await readIndexFile(context);
    if (!idx) return null;
    return {
        modelId: idx.modelId,
        createdAtUtc: idx.createdAtUtc,
        updatedAtUtc: idx.updatedAtUtc,
        count: idx.prs.length,
        prs: idx.prs.map(x => x.pr)
    };
}

async function writeIndexFile(context: vscode.ExtensionContext, file: PrSemanticIndexFile): Promise<void> {
    await ensureDir(context.globalStorageUri);
    const text = JSON.stringify(file);
    await vscode.workspace.fs.writeFile(vscode.Uri.file(getIndexPath(context)), Buffer.from(text, 'utf8'));
}

export async function buildPrSemanticIndex(
    context: vscode.ExtensionContext,
    organization: string,
    headers: Record<string, string>,
    token: vscode.CancellationToken,
    options?: PrSemanticIndexBuildOptions
): Promise<{ prCount: number; modelId: string }>
{
    const modelId = (options?.modelId ?? 'Xenova/all-MiniLM-L6-v2').trim();
    const onProgress = options?.onProgress;

    const report = (update: PrSemanticIndexBuildProgress) => {
        try {
            onProgress?.(update);
        } catch {
            // Progress reporting must never break the build.
        }
    };

    report({ phase: 'init', message: 'Initializing embedding model…', percent: 0 });
    const embed = await getEmbedder(context, modelId);

    report({ phase: 'fetch', message: 'Fetching pull requests from Azure DevOps…', percent: 5 });
    const prs = await listPullRequestsAcrossProjects(organization, headers, token, options);

    const total = prs.length;
    report({
        phase: 'fetch',
        message: total ? `Fetched ${total} PRs. Building embeddings…` : 'Fetched 0 PRs. Building index…',
        percent: 15,
        current: 0,
        total
    });

    const records: Array<{ pr: AdoPullRequestRef; embedding: number[] }> = [];
    let dims: number | undefined;

    const clampPercent = (p: number) => Math.max(0, Math.min(100, Math.round(p)));
    let lastReportedPercent = -1;
    let processed = 0;

    // Throttle progress updates so we don't spam the UI.
    const shouldReport = (p: number) => {
        const cp = clampPercent(p);
        if (cp <= lastReportedPercent) return false;
        // Report every 1% at most; also ensure we report first few updates.
        if (cp - lastReportedPercent >= 1) {
            lastReportedPercent = cp;
            return true;
        }
        return false;
    };

    for (const pr of prs) {
        if (token.isCancellationRequested) break;
        const text = `${pr.title || ''}\n\n${pr.description || ''}`.trim();
        if (!text) continue;

        const { vector, dims: d } = await embed(text);
        if (!vector.length) continue;
        dims = dims ?? d;
        records.push({ pr, embedding: vector });

        processed++;
        if (total) {
            // Map embedding progress to 15%..95%
            const percent = 15 + (processed / total) * 80;
            if (shouldReport(percent)) {
                report({
                    phase: 'embed',
                    message: `Indexing PRs… ${clampPercent(percent)}% (${processed}/${total})`,
                    percent: clampPercent(percent),
                    current: processed,
                    total
                });
            }
        }
    }

    const now = new Date().toISOString();
    const file: PrSemanticIndexFile = {
        version: 1,
        modelId,
        dims,
        createdAtUtc: now,
        updatedAtUtc: now,
        prs: records
    };

    report({ phase: 'write', message: 'Saving semantic index…', percent: 97, current: processed, total });
    await writeIndexFile(context, file);
    report({ phase: 'done', message: `Semantic index ready (${records.length} PRs).`, percent: 100, current: processed, total });
    return { prCount: records.length, modelId };
}

export async function hasPrSemanticIndex(context: vscode.ExtensionContext): Promise<boolean> {
    const idx = await readIndexFile(context);
    return Boolean(idx?.prs?.length);
}

export async function searchPrSemanticIndex(
    context: vscode.ExtensionContext,
    query: string,
    token: vscode.CancellationToken,
    options?: PrSemanticSearchOptions
): Promise<PrSemanticHit[]> {
    const idx = await readIndexFile(context);
    if (!idx || !idx.prs.length) return [];

    const embed = await getEmbedder(context, idx.modelId);
    const { vector: q } = await embed(query);
    if (!q.length) return [];

    const topK = options?.topK ?? 12;

    const scored: PrSemanticHit[] = [];
    for (const row of idx.prs) {
        if (token.isCancellationRequested) break;
        const score = cosineSimilarity(q, row.embedding);
        if (!Number.isFinite(score)) continue;
        scored.push({ pr: row.pr, score });
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, Math.max(1, topK));
}
