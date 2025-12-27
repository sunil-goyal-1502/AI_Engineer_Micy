import * as vscode from 'vscode';
import * as path from 'path';
import * as crypto from 'crypto';
import {
    iterateProjectPullRequests,
    iterateProjectPullRequestsSdk,
    iterateProjectPullRequestsBySearchTextSdk,
    listProjects,
    type AdoPullRequestRef,
    type AdoPullRequestListOptions
} from './adoPrSearchService';

export interface PrSemanticIndexBuildOptions extends AdoPullRequestListOptions {
    /** Embedding model id. Defaults to a small, good general-purpose sentence embedding model. */
    modelId?: string;

    /** Optional list of ADO project names to include. Empty/undefined means all accessible projects. */
    projectNames?: string[];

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
    /** Per-project newest creationDate watermark to support incremental rebuilds. */
    projectWatermarksUtc?: Record<string, string>;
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
const INDEX_CHECKPOINT_FILE_NAME = 'prSemanticIndex.v1.checkpoint.json';
const QUERY_INDEX_FILE_PREFIX = 'prSemanticQueryIndex.v2.';
let cachedEmbedder: ((text: string) => Promise<{ vector: number[]; dims: number }>) | null = null;
let cachedModelId: string | null = null;

let prIndexDebugChannel: vscode.OutputChannel | null = null;
let prIndexDebugLines = 0;

function getPrIndexDebugChannel(): vscode.OutputChannel {
    if (!prIndexDebugChannel) {
        prIndexDebugChannel = vscode.window.createOutputChannel('Micy: PR Index Debug');
        prIndexDebugLines = 0;
    }
    return prIndexDebugChannel;
}

function isPrIndexDebugEnabled(): boolean {
    const cfg = vscode.workspace.getConfiguration('micy');
    return Boolean(cfg.get<boolean>('prs.indexDebugLogging', false));
}

function getDebugNumberSetting(key: string, fallback: number): number {
    const cfg = vscode.workspace.getConfiguration('micy');
    const raw = Number(cfg.get(key, fallback));
    return Number.isFinite(raw) ? raw : fallback;
}

function prIndexDebugLog(message: string, details?: unknown): void {
    if (!isPrIndexDebugEnabled()) return;
    try {
        const maxLines = Math.max(200, getDebugNumberSetting('prs.indexDebugMaxLines', 10_000));
        const channel = getPrIndexDebugChannel();
        if (prIndexDebugLines >= maxLines) {
            channel.clear();
            prIndexDebugLines = 0;
            channel.appendLine(`[${new Date().toISOString()}] (log cleared after ${maxLines} lines)`);
            prIndexDebugLines++;
        }

        const ts = new Date().toISOString();
        channel.appendLine(`[${ts}] ${message}`);
        prIndexDebugLines++;
        if (details !== undefined) {
            try {
                const text = typeof details === 'string' ? details : JSON.stringify(details, null, 2);
                for (const line of String(text).split(/\r?\n/)) {
                    channel.appendLine(`  ${line}`);
                    prIndexDebugLines++;
                }
            } catch {
                // ignore serialization issues
            }
        }
    } catch {
        // never break indexing for debug logging
    }
}

export function showPrIndexDebugLogs(): void {
    try {
        getPrIndexDebugChannel().show(true);
    } catch {
        // ignore
    }
}

export function getPrSemanticIndexFilePath(context: vscode.ExtensionContext): string {
    return getIndexPath(context);
}

export function getPrSemanticIndexCheckpointFilePath(context: vscode.ExtensionContext): string {
    return getCheckpointPath(context);
}

function flattenNumericArray(input: unknown): number[] {
    if (!input) return [];
    if (Array.isArray(input)) {
        // Handle nested arrays like [[...]]
        const first = input[0];
        if (Array.isArray(first)) return (first as any[]).map(x => Number(x)).filter(n => Number.isFinite(n));
        return (input as any[]).map(x => Number(x)).filter(n => Number.isFinite(n));
    }
    // Typed arrays
    const maybeTyped = input as any;
    if (typeof maybeTyped?.length === 'number' && typeof maybeTyped?.BYTES_PER_ELEMENT === 'number') {
        try {
            return Array.from(maybeTyped as ArrayLike<number>).map(x => Number(x)).filter(n => Number.isFinite(n));
        } catch {
            return [];
        }
    }
    return [];
}

function getIndexPath(context: vscode.ExtensionContext): string {
    return path.join(context.globalStorageUri.fsPath, INDEX_FILE_NAME);
}

function getCheckpointPath(context: vscode.ExtensionContext): string {
    return path.join(context.globalStorageUri.fsPath, INDEX_CHECKPOINT_FILE_NAME);
}

function getQueryIndexPath(context: vscode.ExtensionContext, key: string): string {
    return path.join(context.globalStorageUri.fsPath, `${QUERY_INDEX_FILE_PREFIX}${key}.json`);
}

function makeQueryIndexKey(args: { modelId: string; query: string; projects: string[] }): string {
    const q = (args.query || '').trim().toLowerCase();
    const p = (args.projects || []).map(x => String(x).trim().toLowerCase()).filter(Boolean).sort();
    const base = `${args.modelId}|${q}|${p.join(',')}`;
    return crypto.createHash('sha256').update(base).digest('hex').slice(0, 16);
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

        // transformers.js may return a Tensor-like object, or in some cases a plain nested array.
        // Try multiple extraction paths to avoid silently returning empty embeddings.
        let vector: number[] = [];
        let dimsOut: number | undefined;

        if (output && typeof output === 'object') {
            if (output.data != null) {
                vector = flattenNumericArray(output.data);
            } else if (typeof output.tolist === 'function') {
                try {
                    vector = flattenNumericArray(await output.tolist());
                } catch {
                    // ignore
                }
            }
            if (Array.isArray(output.dims) && typeof output.dims[output.dims.length - 1] === 'number') {
                dimsOut = output.dims[output.dims.length - 1];
            }
        }

        if (!vector.length) {
            // Last resort: handle direct arrays.
            vector = flattenNumericArray(output);
        }

        const d = typeof dimsOut === 'number' && Number.isFinite(dimsOut) ? dimsOut : vector.length;
        return { vector, dims: d };
    };

    cachedEmbedder = embed;
    cachedModelId = modelId;
    return embed;
}

async function readIndexFileAtPath(filePath: string): Promise<PrSemanticIndexFile | null> {
    try {
        const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(filePath));
        const text = Buffer.from(bytes).toString('utf8');
        const parsed = JSON.parse(text) as PrSemanticIndexFile;
        if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.prs) || typeof parsed.modelId !== 'string') return null;
        return parsed;
    } catch {
        return null;
    }
}

async function readIndexFileAtOptionalPath(filePath: string): Promise<PrSemanticIndexFile | null> {
    return await readIndexFileAtPath(filePath);
}

async function readPreferredIndexFile(context: vscode.ExtensionContext): Promise<PrSemanticIndexFile | null> {
    // Prefer the newest usable file across primary + checkpoint so we can resume after sleep/network failures
    // even when a previous primary index already exists.
    const primary = await readIndexFileAtPath(getIndexPath(context));
    const checkpoint = await readIndexFileAtPath(getCheckpointPath(context));

    if (!primary) return checkpoint;
    if (!checkpoint) return primary;

    const tsOf = (idx: PrSemanticIndexFile) => {
        const ts = Date.parse(idx.updatedAtUtc || idx.createdAtUtc || '');
        return Number.isFinite(ts) ? ts : 0;
    };

    const pTs = tsOf(primary);
    const cTs = tsOf(checkpoint);
    if (cTs > pTs) return checkpoint;
    if (cTs < pTs) return primary;
    // If timestamps tie/missing, prefer the one with more content.
    return (checkpoint.prs?.length ?? 0) > (primary.prs?.length ?? 0) ? checkpoint : primary;
}

async function readQueryIndexFile(context: vscode.ExtensionContext, key: string): Promise<PrSemanticIndexFile | null> {
    return await readIndexFileAtOptionalPath(getQueryIndexPath(context, key));
}

export async function getPrSemanticIndexSnapshot(context: vscode.ExtensionContext): Promise<PrSemanticIndexSnapshot | null> {
    const idx = await readPreferredIndexFile(context);
    if (!idx) return null;
    return {
        modelId: idx.modelId,
        createdAtUtc: idx.createdAtUtc,
        updatedAtUtc: idx.updatedAtUtc,
        count: idx.prs.length,
        prs: idx.prs.map(x => x.pr)
    };
}

async function atomicWriteJsonFile(filePath: string, jsonText: string): Promise<void> {
    const tmpPath = `${filePath}.tmp`;
    const tmpUri = vscode.Uri.file(tmpPath);
    const targetUri = vscode.Uri.file(filePath);

    // Best-effort cleanup of any previous temp file.
    try {
        await vscode.workspace.fs.delete(tmpUri, { useTrash: false });
    } catch {
        // ignore
    }

    await vscode.workspace.fs.writeFile(tmpUri, Buffer.from(jsonText, 'utf8'));
    // Atomic replace (as supported by VS Code FS provider): rename temp to target.
    await vscode.workspace.fs.rename(tmpUri, targetUri, { overwrite: true });
}

async function writeIndexFile(context: vscode.ExtensionContext, file: PrSemanticIndexFile): Promise<void> {
    await ensureDir(context.globalStorageUri);
    const text = JSON.stringify(file);
    await atomicWriteJsonFile(getIndexPath(context), text);
}

async function writeCheckpointFile(context: vscode.ExtensionContext, file: PrSemanticIndexFile): Promise<void> {
    await ensureDir(context.globalStorageUri);
    const text = JSON.stringify(file);
    await atomicWriteJsonFile(getCheckpointPath(context), text);
}

export async function clearPrSemanticIndex(context: vscode.ExtensionContext): Promise<boolean> {
    try {
        await vscode.workspace.fs.delete(vscode.Uri.file(getIndexPath(context)), { useTrash: false });
        try {
            await vscode.workspace.fs.delete(vscode.Uri.file(getCheckpointPath(context)), { useTrash: false });
        } catch {
            // ignore
        }
        return true;
    } catch {
        // If the primary doesn't exist, try deleting checkpoint.
        try {
            await vscode.workspace.fs.delete(vscode.Uri.file(getCheckpointPath(context)), { useTrash: false });
            return true;
        } catch {
            // If neither file exists or cannot be deleted, treat as not cleared.
            return false;
        }
    }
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

    const cfg = vscode.workspace.getConfiguration('micy');
    const useSdkForIndexing = Boolean(cfg.get<boolean>('prs.useAdoSdkForIndexing', false));

    const sampleEvery = Math.max(1, Math.floor(getDebugNumberSetting('prs.indexDebugSampleEvery', 200)));
    const maxDetail = Math.max(0, Math.floor(getDebugNumberSetting('prs.indexDebugMaxDetail', 25)));
    let detailedEmptyEmbeddingLogged = 0;
    let detailedEmbedErrorLogged = 0;

    const report = (update: PrSemanticIndexBuildProgress) => {
        try {
            onProgress?.(update);
        } catch {
            // Progress reporting must never break the build.
        }
    };

    prIndexDebugLog('buildPrSemanticIndex: start', {
        modelId,
        indexFile: getIndexPath(context),
        globalStorage: context.globalStorageUri?.fsPath,
        platform: process.platform,
        node: process.version,
        options: {
            useAdoSdkForIndexing: useSdkForIndexing,
            maxProjects: options?.maxProjects,
            perProjectPrLimit: options?.perProjectPrLimit,
            maxAgeDays: options?.maxAgeDays,
            maxTotal: options?.maxTotal,
            projectNamesCount: Array.isArray(options?.projectNames) ? options!.projectNames!.length : 0
        }
    });

    // Model init can take a while on first run (download + cache). Give the user visible progress.
    report({ phase: 'init', message: 'Initializing embedding model (first run may download)…', percent: 1 });
    const embed = await getEmbedder(context, modelId);

    prIndexDebugLog('Embedding model initialized');

    if (token.isCancellationRequested) {
        report({ phase: 'done', message: 'Index build cancelled.', percent: 100 });
        throw new Error('Cancelled');
    }

    // Incremental rebuild:
    // - Keep existing embeddings when modelId matches.
    // - Only fetch PRs newer than the per-project watermark (newest creationDate we've already indexed).
    // - Embed as PRs are fetched so progress can show "fetched vs pending" continuously.
    report({ phase: 'fetch', message: 'Preparing incremental PR fetch…', percent: 5 });

    const cutoffMs = Date.now() - (options?.maxAgeDays ?? 730) * 24 * 60 * 60 * 1000;
    const existing = await readPreferredIndexFile(context);

    prIndexDebugLog('Existing index read', existing ? {
        modelId: existing.modelId,
        count: existing.prs?.length,
        createdAtUtc: existing.createdAtUtc,
        updatedAtUtc: existing.updatedAtUtc,
        hasWatermarks: Boolean(existing.projectWatermarksUtc && Object.keys(existing.projectWatermarksUtc).length)
    } : 'none');

    const shouldReuseExisting = Boolean(existing && existing.version === 1 && existing.modelId === modelId);
    prIndexDebugLog('Reuse decision', { shouldReuseExisting });
    const createdAtUtc = shouldReuseExisting ? (existing!.createdAtUtc || new Date().toISOString()) : new Date().toISOString();

    const existingRows = shouldReuseExisting ? (existing!.prs ?? []) : [];

    // Filter existing rows to current window and build key map.
    const keyOf = (pr: AdoPullRequestRef) => `${pr.project}/${pr.repoId}/${pr.pullRequestId}`;
    const existingKeyToRow = new Map<string, { pr: AdoPullRequestRef; embedding: number[] }>();
    const projectWatermarksUtc: Record<string, string> = { ...(shouldReuseExisting ? (existing!.projectWatermarksUtc ?? {}) : {}) };
    const existingCountByProject = new Map<string, number>();

    const withinCutoff = (pr: AdoPullRequestRef) => {
        const created = pr.creationDate ? Date.parse(pr.creationDate) : NaN;
        return !(Number.isFinite(created) && created < cutoffMs);
    };

    for (const row of existingRows) {
        if (!row?.pr || !Array.isArray(row.embedding)) continue;
        if (!withinCutoff(row.pr)) continue;
        existingKeyToRow.set(keyOf(row.pr), row);
        // Compute watermark if missing.
        const project = row.pr.project;
        const cd = row.pr.creationDate;
        if (project && cd) {
            existingCountByProject.set(project, (existingCountByProject.get(project) ?? 0) + 1);
            const prev = projectWatermarksUtc[project];
            if (!prev || (Date.parse(cd) > Date.parse(prev))) {
                projectWatermarksUtc[project] = cd;
            }
        }
    }

    const records: Array<{ pr: AdoPullRequestRef; embedding: number[] }> = Array.from(existingKeyToRow.values());
    let dims: number | undefined = shouldReuseExisting ? existing?.dims : undefined;

    // Periodic checkpointing so users don't lose long builds due to sleep/network failures.
    const checkpointEveryMs = Math.max(10_000, Math.floor(getDebugNumberSetting('prs.indexCheckpointEveryMs', 60_000)));
    let lastCheckpointMs = 0;
    const maybeCheckpoint = async (reason: string) => {
        const nowMs = Date.now();
        if (nowMs - lastCheckpointMs < checkpointEveryMs) return;
        lastCheckpointMs = nowMs;
        try {
            const nowIso = new Date().toISOString();
            const checkpoint: PrSemanticIndexFile = {
                version: 1,
                modelId,
                dims,
                createdAtUtc,
                updatedAtUtc: nowIso,
                projectWatermarksUtc,
                prs: records
            };
            await writeCheckpointFile(context, checkpoint);
            prIndexDebugLog('Checkpoint saved', { reason, count: records.length, updatedAtUtc: nowIso });
        } catch (e) {
            prIndexDebugLog('Checkpoint write failed (ignored)', e instanceof Error ? e.message : String(e));
        }
    };

    const maxProjects = options?.maxProjects;
    const perProjectPrLimit = options?.perProjectPrLimit ?? 200;
    const projectNames = Array.isArray(options?.projectNames)
        ? options!.projectNames!.map(p => String(p).trim()).filter(Boolean)
        : [];

    // Build project list.
    const allProjects = await listProjects(organization, headers, token);
    let projects = typeof maxProjects === 'number' ? allProjects.slice(0, Math.max(1, maxProjects)) : allProjects;
    if (projectNames.length) {
        const wanted = new Set(projectNames.map(p => p.toLowerCase()));
        projects = projects.filter(p => wanted.has((p.name || '').toLowerCase()));
    }

    // Progress accounting + diagnostics.
    const totalProjects = Math.max(1, projects.length);
    const totalTarget = totalProjects * Math.max(1, perProjectPrLimit);
    let totalFetched = 0;
    let embeddedNew = 0;
    let skippedAlreadyIndexed = 0;
    let skippedEmptyText = 0;
    let skippedEmptyEmbedding = 0;
    const rawMaxTotal = options?.maxTotal;
    const maxTotal = (typeof rawMaxTotal === 'number' && Number.isFinite(rawMaxTotal)) ? rawMaxTotal : undefined;
    const hasMaxTotal = typeof maxTotal === 'number' && maxTotal > 0;

    const clampPercent = (p: number) => Math.max(0, Math.min(100, p));
    let lastReportedPercent = -1;
    const shouldReport = (p: number) => {
        const cp = clampPercent(p);
        // Report at ~0.2% granularity to keep UI responsive without spamming.
        if (cp - lastReportedPercent >= 0.2) {
            lastReportedPercent = cp;
            return true;
        }
        return false;
    };

    const formatCount = (n: number) => n.toLocaleString();

    report({
        phase: 'fetch',
        message: `Fetching PRs (incremental): ${projects.length} projects; cutoff ${(options?.maxAgeDays ?? 730)} days; reusing ${formatCount(records.length)} existing embeddings…`,
        percent: 8
    });

    prIndexDebugLog('Project list prepared', {
        totalProjects: projects.length,
        filteredBySetting: Array.isArray(options?.projectNames) && options!.projectNames!.length > 0,
        perProjectPrLimit,
        cutoffMs,
        cutoffUtc: new Date(cutoffMs).toISOString()
    });

    for (let projectIndex = 0; projectIndex < projects.length; projectIndex++) {
        const p = projects[projectIndex];
        if (token.isCancellationRequested) break;
        if (hasMaxTotal && totalFetched >= maxTotal!) break;
        const project = p.name;
        const watermark = projectWatermarksUtc[project];
        let newestSeenInProject: string | undefined;

        // If the existing index has fewer PRs for this project than the configured cap,
        // backfill older PRs (within the maxAgeDays window) instead of stopping at the watermark.
        // This lets users gradually build deeper history by increasing the per-project cap.
        const existingCount = existingCountByProject.get(project) ?? 0;
        const shouldBackfill = existingCount > 0 && existingCount < perProjectPrLimit;

        prIndexDebugLog(`Project start ${projectIndex + 1}/${totalProjects}: ${project}`, {
            watermark,
            perProjectPrLimit,
            sampleEvery,
            maxDetail
        });

        // Base progress is project-based so it advances even when totals are huge.
        const base = 10;
        const span = 80;
        const projectSlice = span / totalProjects;
        report({
            phase: 'fetch',
            message: `Project ${projectIndex + 1}/${totalProjects}: ${project} — fetching PRs…`,
            percent: clampPercent(base + projectSlice * projectIndex)
        });

        const iterFn = useSdkForIndexing ? iterateProjectPullRequestsSdk : iterateProjectPullRequests;
        const iter = iterFn(organization, project, headers, token, {
            perProjectLimit: perProjectPrLimit,
            cutoffMs,
            stopAtOrBeforeCreationDateUtc: shouldBackfill ? undefined : watermark,
            onProgress: ({ fetchedInProject, perProjectLimit }) => {
                // Progress within a project: move quickly for the first N PRs so it doesn't look stuck.
                const visibleGoal = Math.max(1, Math.min(perProjectLimit, 200));
                const withinProject = Math.min(1, fetchedInProject / visibleGoal);
                // NOTE: This callback runs *before* the outer loop increments `totalFetched`.
                // `totalFetched` already includes (fetchedInProject - 1) for the current project,
                // so adding fetchedInProject would double-count. The best estimate for the
                // total after the next yield is `totalFetched + 1`.
                const effectiveTotalFetched = totalFetched + 1;
                const pendingMax = Math.max(0, totalTarget - effectiveTotalFetched);
                const pct = base + projectSlice * (projectIndex + withinProject);
                // Always report the message so users see the fetched counter advance.
                // Percent updates are throttled separately to avoid UI churn.
                report({
                    phase: 'fetch',
                    message: `Project ${projectIndex + 1}/${totalProjects}: ${project} — fetched ${formatCount(effectiveTotalFetched)} PRs total (project ${formatCount(fetchedInProject)}/${formatCount(perProjectLimit)}); ≤${formatCount(pendingMax)} pending max; embedded ${formatCount(embeddedNew)} new; skipped already-indexed ${formatCount(skippedAlreadyIndexed)}, empty-text ${formatCount(skippedEmptyText)}, empty-embedding ${formatCount(skippedEmptyEmbedding)}…`,
                    percent: shouldReport(pct) ? clampPercent(pct) : clampPercent(pct),
                    current: effectiveTotalFetched,
                    total: totalTarget
                });
            }
            ,
            onDebug: (e) => {
                prIndexDebugLog(`ADO paging${useSdkForIndexing ? ' (SDK)' : ''}: ${e.event}`, e.data);
            }
        });

        for await (const pr of iter) {
            if (token.isCancellationRequested) break;

            if (hasMaxTotal && totalFetched >= maxTotal!) {
                break;
            }

            totalFetched++;

            if (totalFetched === 1 || totalFetched % sampleEvery === 0) {
                prIndexDebugLog('Fetched PR sample', {
                    totalFetched,
                    project,
                    pr: {
                        pullRequestId: pr.pullRequestId,
                        repoId: pr.repoId,
                        repoName: pr.repoName,
                        creationDate: pr.creationDate,
                        titleLen: (pr.title || '').length,
                        descLen: (pr.description || '').length
                    }
                });
            }
            if (pr.creationDate) {
                if (!newestSeenInProject || Date.parse(pr.creationDate) > Date.parse(newestSeenInProject)) {
                    newestSeenInProject = pr.creationDate;
                }
            }

            const key = keyOf(pr);
            if (existingKeyToRow.has(key)) {
                skippedAlreadyIndexed++;
                continue; // already indexed
            }

            const text = `${pr.title || ''}\n\n${pr.description || ''}`.trim();
            if (!text) {
                skippedEmptyText++;
                if (detailedEmptyEmbeddingLogged < maxDetail) {
                    detailedEmptyEmbeddingLogged++;
                    prIndexDebugLog('Skip empty-text', {
                        totalFetched,
                        project,
                        pullRequestId: pr.pullRequestId,
                        repoName: pr.repoName,
                        titlePreview: (pr.title || '').slice(0, 120)
                    });
                }
                continue;
            }

            let vector: number[] = [];
            let d = 0;
            try {
                const res = await embed(text);
                vector = res.vector;
                d = res.dims;
            } catch (e) {
                if (detailedEmbedErrorLogged < maxDetail) {
                    detailedEmbedErrorLogged++;
                    prIndexDebugLog('Embed error', {
                        totalFetched,
                        project,
                        pullRequestId: pr.pullRequestId,
                        repoName: pr.repoName,
                        titlePreview: (pr.title || '').slice(0, 120),
                        textLen: text.length,
                        error: e instanceof Error ? { message: e.message, stack: e.stack } : String(e)
                    });
                }
                throw e;
            }
            if (!vector.length) {
                skippedEmptyEmbedding++;
                if (detailedEmptyEmbeddingLogged < maxDetail) {
                    detailedEmptyEmbeddingLogged++;
                    prIndexDebugLog('Skip empty-embedding', {
                        totalFetched,
                        project,
                        pullRequestId: pr.pullRequestId,
                        repoName: pr.repoName,
                        titlePreview: (pr.title || '').slice(0, 120),
                        textLen: text.length,
                        dims: d
                    });
                }
                continue;
            }

            if (embeddedNew === 0 || embeddedNew % sampleEvery === 0) {
                prIndexDebugLog('Embedded PR sample', {
                    totalFetched,
                    embeddedNew: embeddedNew + 1,
                    project,
                    pullRequestId: pr.pullRequestId,
                    repoName: pr.repoName,
                    vectorLen: vector.length,
                    dims: d
                });
            }
            dims = dims ?? d;
            existingKeyToRow.set(key, { pr, embedding: vector });
            records.push({ pr, embedding: vector });
            embeddedNew++;

            if (pr.project) {
                existingCountByProject.set(pr.project, (existingCountByProject.get(pr.project) ?? 0) + 1);
            }

            // Opportunistic checkpoint during long runs.
            if (embeddedNew === 1 || embeddedNew % Math.max(50, sampleEvery) === 0) {
                await maybeCheckpoint('during-embed');
            }

            const pendingMax = Math.max(0, totalTarget - totalFetched);
            const visibleGoal = Math.max(1, Math.min(perProjectPrLimit, 200));
            const pct = base + projectSlice * (projectIndex + Math.min(1, (totalFetched % perProjectPrLimit) / visibleGoal));
            // Report frequently enough to show counters moving, even if percent barely changes.
            if (shouldReport(pct) || (totalFetched % 50 === 0)) {
                report({
                    phase: 'embed',
                    message: `Project ${projectIndex + 1}/${totalProjects}: ${project} — fetched ${formatCount(totalFetched)} PRs (≤${formatCount(pendingMax)} pending max); embedded ${formatCount(embeddedNew)} new; skipped already-indexed ${formatCount(skippedAlreadyIndexed)}, empty-text ${formatCount(skippedEmptyText)}, empty-embedding ${formatCount(skippedEmptyEmbedding)}…`,
                    percent: clampPercent(pct),
                    current: totalFetched,
                    total: totalTarget
                });
            }
        }

        // Update watermark to the newest PR we observed this run (if any).
        if (newestSeenInProject) {
            const prev = projectWatermarksUtc[project];
            if (!prev || Date.parse(newestSeenInProject) > Date.parse(prev)) {
                projectWatermarksUtc[project] = newestSeenInProject;
            }
        }

        // Checkpoint after finishing each project so work survives failures.
        await maybeCheckpoint(`after-project:${project}`);
    }

    const now = new Date().toISOString();
    const file: PrSemanticIndexFile = {
        version: 1,
        modelId,
        dims,
        createdAtUtc,
        updatedAtUtc: now,
        projectWatermarksUtc,
        prs: records
    };

    if (token.isCancellationRequested) {
        // Do not overwrite an existing index with partial/empty results.
        report({ phase: 'done', message: 'Index build cancelled (not saved).', percent: 100, current: totalFetched, total: totalTarget });
        throw new Error('Cancelled');
    }

    report({ phase: 'write', message: 'Saving semantic index…', percent: 97, current: totalFetched, total: totalTarget });
    await writeIndexFile(context, file);
    // Best-effort: remove checkpoint after successful write.
    try {
        await vscode.workspace.fs.delete(vscode.Uri.file(getCheckpointPath(context)), { useTrash: false });
    } catch {
        // ignore
    }
    const reused = Math.max(0, records.length - embeddedNew);
    const cappedNote = hasMaxTotal ? `; capped at ${formatCount(maxTotal!)} streamed` : '';
    report({
        phase: 'done',
        message: `Semantic index ready (${formatCount(records.length)} PRs; +${formatCount(embeddedNew)} new; reused ${formatCount(reused)}; streamed ${formatCount(totalFetched)} PRs${cappedNote}; skipped: already-indexed ${formatCount(skippedAlreadyIndexed)}, empty-text ${formatCount(skippedEmptyText)}, empty-embedding ${formatCount(skippedEmptyEmbedding)}).`,
        percent: 100,
        current: totalFetched,
        total: totalTarget
    });
    return { prCount: records.length, modelId };
}

export async function buildPrSemanticIndexForQuery(
    context: vscode.ExtensionContext,
    organization: string,
    headers: Record<string, string>,
    token: vscode.CancellationToken,
    query: string,
    options?: PrSemanticIndexBuildOptions
): Promise<{ prCount: number; modelId: string; indexKey: string }>
{
    const modelId = (options?.modelId ?? 'Xenova/all-MiniLM-L6-v2').trim();
    const onProgress = options?.onProgress;

    const report = (update: PrSemanticIndexBuildProgress) => {
        try { onProgress?.(update); } catch { /* ignore */ }
    };

    const projectNames = Array.isArray(options?.projectNames)
        ? options!.projectNames!.map(p => String(p).trim()).filter(Boolean)
        : [];

    const indexKey = makeQueryIndexKey({ modelId, query, projects: projectNames });
    const indexPath = getQueryIndexPath(context, indexKey);

    prIndexDebugLog('buildPrSemanticIndexForQuery: start', {
        modelId,
        indexKey,
        indexFile: indexPath,
        queryPreview: String(query).slice(0, 200),
        projectNamesCount: projectNames.length
    });

    report({ phase: 'init', message: 'Initializing embedding model…', percent: 1 });
    const embed = await getEmbedder(context, modelId);

    if (token.isCancellationRequested) {
        report({ phase: 'done', message: 'Query index build cancelled.', percent: 100 });
        throw new Error('Cancelled');
    }

    // Reuse existing query index if compatible.
    const existing = await readQueryIndexFile(context, indexKey);
    const shouldReuseExisting = Boolean(existing && existing.version === 1 && existing.modelId === modelId);
    const createdAtUtc = shouldReuseExisting ? (existing!.createdAtUtc || new Date().toISOString()) : new Date().toISOString();
    const existingRows = shouldReuseExisting ? (existing!.prs ?? []) : [];
    const keyOf = (pr: AdoPullRequestRef) => `${pr.project}/${pr.repoId}/${pr.pullRequestId}`;
    const existingKeyToRow = new Map<string, { pr: AdoPullRequestRef; embedding: number[] }>();
    for (const row of existingRows) {
        if (!row?.pr || !Array.isArray(row.embedding)) continue;
        existingKeyToRow.set(keyOf(row.pr), row);
    }

    const records: Array<{ pr: AdoPullRequestRef; embedding: number[] }> = Array.from(existingKeyToRow.values());
    let dims: number | undefined = shouldReuseExisting ? existing?.dims : undefined;

    report({ phase: 'fetch', message: 'Listing projects…', percent: 5 });
    const allProjects = await listProjects(organization, headers, token);
    let projects = allProjects;
    if (projectNames.length) {
        const wanted = new Set(projectNames.map(p => p.toLowerCase()));
        projects = projects.filter(p => wanted.has((p.name || '').toLowerCase()));
    }

    // Query-scoped indexing: do NOT apply maxAgeDays by default; only apply if caller passes it.
    const cutoffMs = (typeof options?.maxAgeDays === 'number' && Number.isFinite(options.maxAgeDays))
        ? (Date.now() - options.maxAgeDays * 24 * 60 * 60 * 1000)
        : undefined;

    const perProjectHardLimit = Math.max(1, Math.min(options?.perProjectPrLimit ?? 200_000, 200_000));
    const totalProjects = Math.max(1, projects.length);
    let fetchedTotal = 0;
    let embeddedNew = 0;
    let skippedAlreadyIndexed = 0;
    let skippedEmptyText = 0;
    let skippedEmptyEmbedding = 0;

    report({ phase: 'fetch', message: `Fetching PRs from ADO by query across ${projects.length} projects (status=all; all branches)…`, percent: 8 });

    for (let projectIndex = 0; projectIndex < projects.length; projectIndex++) {
        const p = projects[projectIndex];
        if (token.isCancellationRequested) break;

        const project = p.name;
        report({
            phase: 'fetch',
            message: `Project ${projectIndex + 1}/${totalProjects}: ${project} — fetching matching PRs…`,
            percent: 10 + (80 * projectIndex) / totalProjects
        });

        const iter = iterateProjectPullRequestsBySearchTextSdk(organization, project, headers, token, {
            perProjectLimit: perProjectHardLimit,
            cutoffMs,
            searchText: query,
            onProgress: ({ fetchedInProject }) => {
                report({
                    phase: 'fetch',
                    message: `Project ${projectIndex + 1}/${totalProjects}: ${project} — fetched ${fetchedTotal + 1} total; project ${fetchedInProject}; embedded ${embeddedNew} new…`,
                    percent: 10 + (80 * (projectIndex + 0.2)) / totalProjects
                });
            }
        });

        for await (const pr of iter) {
            if (token.isCancellationRequested) break;
            fetchedTotal++;

            const key = keyOf(pr);
            if (existingKeyToRow.has(key)) {
                skippedAlreadyIndexed++;
                continue;
            }

            const text = `${pr.title || ''}\n\n${pr.description || ''}`.trim();
            if (!text) {
                skippedEmptyText++;
                continue;
            }

            const { vector, dims: d } = await embed(text);
            if (!vector.length) {
                skippedEmptyEmbedding++;
                continue;
            }

            dims = dims ?? d;
            existingKeyToRow.set(key, { pr, embedding: vector });
            records.push({ pr, embedding: vector });
            embeddedNew++;

            if (embeddedNew % 200 === 0) {
                report({
                    phase: 'embed',
                    message: `Embedded ${embeddedNew} new PRs (total ${records.length}); skipped already-indexed ${skippedAlreadyIndexed}…`,
                    percent: 10 + (80 * (projectIndex + 0.6)) / totalProjects
                });
            }
        }
    }

    if (token.isCancellationRequested) {
        report({ phase: 'done', message: 'Query index build cancelled (not saved).', percent: 100 });
        throw new Error('Cancelled');
    }

    const now = new Date().toISOString();
    const file: PrSemanticIndexFile = {
        version: 1,
        modelId,
        dims,
        createdAtUtc,
        updatedAtUtc: now,
        // Query index does not use watermarks.
        prs: records
    };

    report({ phase: 'write', message: 'Saving query semantic index…', percent: 97 });
    await atomicWriteJsonFile(indexPath, JSON.stringify(file));
    report({ phase: 'done', message: `Query semantic index ready (${records.length} PRs; +${embeddedNew} new).`, percent: 100 });
    prIndexDebugLog('buildPrSemanticIndexForQuery: done', {
        indexKey,
        prCount: records.length,
        embeddedNew,
        fetchedTotal,
        skippedAlreadyIndexed,
        skippedEmptyText,
        skippedEmptyEmbedding
    });

    return { prCount: records.length, modelId, indexKey };
}

export async function searchPrSemanticIndexForQuery(
    context: vscode.ExtensionContext,
    indexKey: string,
    query: string,
    token: vscode.CancellationToken,
    options?: PrSemanticSearchOptions
): Promise<PrSemanticHit[]> {
    const idx = await readQueryIndexFile(context, indexKey);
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

export async function hasPrSemanticIndex(context: vscode.ExtensionContext): Promise<boolean> {
    const idx = await readPreferredIndexFile(context);
    return Boolean(idx?.prs?.length);
}

export async function searchPrSemanticIndex(
    context: vscode.ExtensionContext,
    query: string,
    token: vscode.CancellationToken,
    options?: PrSemanticSearchOptions
): Promise<PrSemanticHit[]> {
    const idx = await readPreferredIndexFile(context);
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
