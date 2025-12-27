import * as vscode from 'vscode';
import * as azdev from 'azure-devops-node-api';
import type * as GitApi from 'azure-devops-node-api/GitApi';
import * as GitInterfaces from 'azure-devops-node-api/interfaces/GitInterfaces';
import type { WebApi } from 'azure-devops-node-api/WebApi';

export interface AdoProjectRef {
    id: string;
    name: string;
}

export interface AdoIdentityRef {
    displayName?: string;
    uniqueName?: string;
    id?: string;
}

export interface AdoRepositoryRef {
    id: string;
    name: string;
}

export interface AdoPullRequestRef {
    organization: string;
    project: string;
    repoId: string;
    repoName: string;
    pullRequestId: number;
    title: string;
    description?: string;
    status?: string;
    createdBy?: AdoIdentityRef;
    creationDate?: string;
    url?: string;
    webUrl?: string;
}

export async function resolveRepositoryIdByName(
    organization: string,
    project: string,
    repoName: string,
    headers: Record<string, string>,
    token: vscode.CancellationToken
): Promise<string | undefined> {
    const org = normalizeOrgUrl(organization);
    const name = (repoName || '').trim();
    if (!name) return undefined;

    // Fast path: direct repository lookup.
    try {
        const url = `${org}/${encodeAdoPathSegment(project)}/_apis/git/repositories/${encodeAdoPathSegment(name)}?api-version=7.0`;
        const repo = await fetchJson<any>(url, headers, token);
        const id = repo?.id;
        return typeof id === 'string' && id.trim() ? id.trim() : undefined;
    } catch {
        // Fall through.
    }

    // Fallback: list repositories and match by name.
    try {
        const url = `${org}/${encodeAdoPathSegment(project)}/_apis/git/repositories?api-version=7.0`;
        const data = await fetchJson<{ value?: Array<{ id: string; name: string }> }>(url, headers, token);
        const match = (data.value ?? []).find(r => (r?.name || '').toLowerCase() === name.toLowerCase());
        return match?.id?.trim() || undefined;
    } catch {
        return undefined;
    }
}

export async function getPullRequestRef(
    organization: string,
    project: string,
    repoId: string,
    pullRequestId: number,
    headers: Record<string, string>,
    token: vscode.CancellationToken
): Promise<AdoPullRequestRef> {
    const org = normalizeOrgUrl(organization);
    const url = `${org}/${encodeAdoPathSegment(project)}/_apis/git/repositories/${encodeAdoPathSegment(repoId)}/pullRequests/${pullRequestId}?api-version=7.0`;
    const pr = await fetchJson<any>(url, headers, token);

    const repoName = String(pr?.repository?.name ?? '');
    const title = String(pr?.title ?? '');
    const webUrl = typeof pr?._links?.web?.href === 'string' ? pr._links.web.href : undefined;

    return {
        organization: org,
        project,
        repoId,
        repoName,
        pullRequestId,
        title,
        description: typeof pr?.description === 'string' ? pr.description : undefined,
        status: typeof pr?.status === 'string' ? pr.status : undefined,
        createdBy: pr?.createdBy ? {
            displayName: pr.createdBy.displayName,
            uniqueName: pr.createdBy.uniqueName,
            id: pr.createdBy.id
        } : undefined,
        creationDate: pr?.creationDate,
        url: pr?.url,
        webUrl
    };
}

export interface AdoPullRequestSearchHit {
    pr: AdoPullRequestRef;
    score: number;
    highlights: string[];
}

export interface AdoPullRequestSearchOptions {
    maxProjects?: number;
    perProjectPrLimit?: number;
    maxAgeDays?: number;
    maxResults?: number;
}

export interface AdoPullRequestListOptions {
    maxProjects?: number;
    perProjectPrLimit?: number;
    maxAgeDays?: number;
    /** Hard cap across all projects (best-effort). */
    maxTotal?: number;
}

function normalizeOrgUrl(org: string): string {
    const trimmed = (org || '').trim().replace(/\/+$/, '');
    return trimmed;
}

function encodeAdoPathSegment(input: string): string {
    const raw = String(input ?? '').trim();
    if (!raw) return '';
    // Avoid double-encoding: decode once if possible, then encode.
    try {
        return encodeURIComponent(decodeURIComponent(raw));
    } catch {
        return encodeURIComponent(raw);
    }
}

function getConfiguredPrFetchPageSize(hardLimit: number): number {
    // Larger page sizes drastically reduce the number of ADO calls during indexing.
    // ADO tenants can have different practical limits; clamp to a reasonable max.
    const cfg = vscode.workspace.getConfiguration('micy');
    const raw = Number(cfg.get('prs.indexFetchPageSize', 500));
    const desired = Number.isFinite(raw) ? Math.floor(raw) : 500;
    const clamped = Math.max(1, Math.min(1000, desired));
    return Math.max(1, Math.min(clamped, Math.max(1, hardLimit)));
}

const DEFAULT_STOPWORDS = new Set([
    'a', 'an', 'the', 'to', 'of', 'and', 'or', 'for', 'in', 'on', 'with', 'from', 'by', 'as', 'at', 'into', 'via',
    'is', 'are', 'was', 'were', 'be', 'been', 'being',
    'this', 'that', 'these', 'those',
    'please', 'help',
    // Query-intent verbs that rarely help matching PR text
    'find', 'show', 'list', 'search'
]);

// Generic software/change words that often dominate but are low-signal.
// This is intentionally broad and not tailored to any single PR or repository.
const WEAK_SIGNAL_TERMS = new Set([
    'add', 'adds', 'added',
    'fix', 'fixes', 'fixed',
    'update', 'updates', 'updated',
    'change', 'changes',
    'improve', 'improves', 'improved',
    'refactor', 'refactors', 'refactored',
    'service', 'services',
    'api', 'sdk',
    'log', 'logs', 'logging',
    'fetch', 'fetches', 'fetched', 'fetching',
    'get', 'gets', 'getting'
]);

function normalizeText(input: string): string {
    return (input || '')
        .toLowerCase()
        // Convert separators/punct to spaces, keep alphanumerics
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function stemToken(token: string): string {
    let t = token;
    if (t.length <= 3) return t;
    // Very lightweight stemming to handle common plurals/verb forms.
    if (t.endsWith('ing') && t.length > 5) t = t.slice(0, -3);
    else if (t.endsWith('ed') && t.length > 4) t = t.slice(0, -2);
    else if (t.endsWith('es') && t.length > 4) t = t.slice(0, -2);
    else if (t.endsWith('s') && t.length > 3) t = t.slice(0, -1);
    return t;
}

function tokenize(input: string, stopwords: Set<string> = DEFAULT_STOPWORDS): string[] {
    const norm = normalizeText(input);
    if (!norm) return [];
    const tokens = norm.split(' ').map(t => t.trim()).filter(Boolean);
    const filtered = tokens
        .filter(t => t.length >= 2)
        .filter(t => !stopwords.has(t))
        .map(stemToken)
        .filter(Boolean);
    // De-dupe but preserve order.
    const seen = new Set<string>();
    const out: string[] = [];
    for (const t of filtered) {
        if (seen.has(t)) continue;
        seen.add(t);
        out.push(t);
    }
    return out;
}

function buildSearchTokens(query: string): { all: string[]; strong: string[] } {
    const all = tokenize(query);
    const strong = all.filter(t => !WEAK_SIGNAL_TERMS.has(t));
    return { all, strong };
}

function buildSearchTextFromTokens(tokens: string[]): string {
    return (tokens || []).join(' ').trim();
}

function tokenSet(input: string): Set<string> {
    return new Set(tokenize(input));
}

function computeTokenWeights(queryTokens: string[], prs: AdoPullRequestRef[]): Map<string, number> {
    // IDF-like weighting computed from the candidate set.
    // Rare query tokens get higher weight, generic tokens get lower weight.
    const df = new Map<string, number>();
    const tokens = queryTokens ?? [];
    for (const t of tokens) df.set(t, 0);

    for (const pr of prs) {
        const seen = new Set<string>();
        for (const tok of tokenize((pr.title ?? '') + ' ' + (pr.description ?? ''))) {
            if (df.has(tok)) seen.add(tok);
        }
        for (const tok of seen) {
            df.set(tok, (df.get(tok) ?? 0) + 1);
        }
    }

    const n = Math.max(1, prs.length);
    const weights = new Map<string, number>();
    for (const t of tokens) {
        const d = df.get(t) ?? 0;
        // Smooth IDF: ln((N+1)/(df+1)) + 1
        const w = Math.log((n + 1) / (d + 1)) + 1;
        // Downweight very generic software terms further.
        const weakPenalty = WEAK_SIGNAL_TERMS.has(t) ? 0.6 : 1.0;
        weights.set(t, w * weakPenalty);
    }
    return weights;
}

function computeScore(
    queryTokens: string[],
    pr: AdoPullRequestRef,
    tokenWeights: Map<string, number>
): { score: number; highlights: string[] } {
    const qTokens = (queryTokens || []).filter(Boolean);
    if (!qTokens.length) return { score: 0, highlights: [] };

    const title = pr.title ?? '';
    const description = pr.description ?? '';

    const titleTokens = tokenSet(title);
    const descTokens = tokenSet(description);
    const repoTokens = tokenSet(pr.repoName ?? '');
    const projectTokens = tokenSet(pr.project ?? '');

    let score = 0;
    const highlights: string[] = [];

    let matched = 0;
    let matchedWeight = 0;
    let totalWeight = 0;
    for (const t of qTokens) totalWeight += (tokenWeights.get(t) ?? 1);

    for (const t of qTokens) {
        const w = tokenWeights.get(t) ?? 1;
        if (titleTokens.has(t)) {
            score += 18 * w;
            matched += 1;
            matchedWeight += w;
            highlights.push(`title:${t}`);
            continue;
        }
        if (descTokens.has(t)) {
            score += 9 * w;
            matched += 1;
            matchedWeight += w;
            highlights.push(`desc:${t}`);
            continue;
        }
        if (repoTokens.has(t)) {
            score += 4 * w;
            matched += 1;
            matchedWeight += w;
            highlights.push(`repo:${t}`);
            continue;
        }
        if (projectTokens.has(t)) {
            score += 2 * w;
            matched += 1;
            matchedWeight += w;
            highlights.push(`project:${t}`);
            continue;
        }
    }

    // Reward weighted coverage: prefer PRs that match more of the high-signal tokens.
    const coverage = totalWeight > 0 ? (matchedWeight / totalWeight) : 0;
    score += Math.round(coverage * 12);
    highlights.push(`coverage:${matched}/${qTokens.length}`);

    // Phrase-ish boost: if the normalized query tokens appear in-order in the title, boost.
    const normTitle = normalizeText(title);
    const normQuery = qTokens.join(' ');
    if (normQuery && normTitle.includes(normQuery)) {
        score += 18;
        highlights.push('phrase:title');
    }

    // Mild recency boost (should never outweigh strong title matches).
    const created = pr.creationDate ? Date.parse(pr.creationDate) : NaN;
    if (Number.isFinite(created)) {
        const ageDays = (Date.now() - created) / (24 * 60 * 60 * 1000);
        if (ageDays < 14) score += 3;
        else if (ageDays < 60) score += 1;
    }

    return { score, highlights };
}

async function fetchJson<T>(url: string, headers: Record<string, string>, token: vscode.CancellationToken): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    token.onCancellationRequested(() => controller.abort());

    try {
        const res = await fetch(url, {
            method: 'GET',
            headers,
            signal: controller.signal
        });
        if (!res.ok) {
            const text = await res.text().catch(() => '');
            throw new Error(`ADO request failed: ${res.status} ${res.statusText} (${url})${text ? `\n${text}` : ''}`);
        }
        return await res.json() as T;
    } finally {
        clearTimeout(timeout);
    }
}

async function runPool<TIn, TOut>(items: TIn[], concurrency: number, worker: (item: TIn) => Promise<TOut>): Promise<TOut[]> {
    const results: TOut[] = [];
    let index = 0;

    const runners = Array.from({ length: Math.max(1, concurrency) }, async () => {
        while (index < items.length) {
            const current = items[index++];
            results.push(await worker(current));
        }
    });

    await Promise.all(runners);
    return results;
}

export async function listProjects(organization: string, headers: Record<string, string>, token: vscode.CancellationToken): Promise<AdoProjectRef[]> {
    const org = normalizeOrgUrl(organization);
    const projects: AdoProjectRef[] = [];

    // ADO uses continuation token in headers; also supports $top.
    let continuation: string | undefined;
    for (let i = 0; i < 50; i++) {
        const url = new URL(`${org}/_apis/projects`);
        url.searchParams.set('api-version', '7.0');
        url.searchParams.set('$top', '100');
        if (continuation) {
            url.searchParams.set('continuationToken', continuation);
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30_000);
        token.onCancellationRequested(() => controller.abort());

        try {
            const res = await fetch(url.toString(), { headers, signal: controller.signal });
            if (!res.ok) {
                const text = await res.text().catch(() => '');
                throw new Error(`ADO request failed: ${res.status} ${res.statusText} (${url})${text ? `\n${text}` : ''}`);
            }
            const data = await res.json() as { value?: Array<{ id: string; name: string }>; count?: number };
            for (const p of data.value ?? []) {
                if (p?.id && p?.name) {
                    projects.push({ id: p.id, name: p.name });
                }
            }
            continuation = res.headers.get('x-ms-continuationtoken') ?? undefined;
            if (!continuation) break;
        } finally {
            clearTimeout(timeout);
        }
    }

    return projects;
}

export interface AdoProjectPullRequestIteratorOptions {
    /** Max PRs to yield for this project. */
    perProjectLimit: number;
    /** Stop once PR creationDate is <= this (ISO UTC string). Best-effort (relies on newest-first ordering). */
    stopAtOrBeforeCreationDateUtc?: string;
    /** Stop once PR creationDate is < this cutoff (milliseconds since epoch). */
    cutoffMs?: number;
    /** Optional hook for progress reporting. */
    onProgress?: (p: { fetchedInProject: number; perProjectLimit: number }) => void;
    /** Optional debug hook for paging diagnostics. */
    onDebug?: (e: { event: string; data?: any }) => void;
}

function tryExtractBearerToken(authHeader: string | undefined): string | undefined {
    const h = (authHeader || '').trim();
    if (!h) return undefined;
    if (/^bearer\s+/i.test(h)) return h.replace(/^bearer\s+/i, '').trim() || undefined;
    return undefined;
}

function tryExtractPatFromBasicHeader(authHeader: string | undefined): string | undefined {
    const h = (authHeader || '').trim();
    if (!h) return undefined;
    if (!/^basic\s+/i.test(h)) return undefined;
    const b64 = h.replace(/^basic\s+/i, '').trim();
    if (!b64) return undefined;
    try {
        const decoded = Buffer.from(b64, 'base64').toString('utf8');
        // ADO PAT basic auth commonly uses ":<PAT>".
        const idx = decoded.indexOf(':');
        if (idx === -1) return undefined;
        const pat = decoded.slice(idx + 1).trim();
        return pat || undefined;
    } catch {
        return undefined;
    }
}

async function getGitApiFromHeaders(organization: string, headers: Record<string, string>): Promise<GitApi.IGitApi> {
    const org = normalizeOrgUrl(organization);
    const authHeader = headers?.Authorization || headers?.authorization;
    const bearer = tryExtractBearerToken(authHeader);
    const pat = bearer ? undefined : tryExtractPatFromBasicHeader(authHeader);

    if (bearer) {
        const handler = azdev.getBearerHandler(bearer);
        const webApi = new azdev.WebApi(org, handler);
        return await webApi.getGitApi();
    }
    if (pat) {
        const handler = azdev.getPersonalAccessTokenHandler(pat);
        const webApi = new azdev.WebApi(org, handler);
        return await webApi.getGitApi();
    }

    throw new Error('Unable to create ADO SDK client: Authorization header must be Bearer or Basic(PAT).');
}

async function getWebApiFromHeaders(organization: string, headers: Record<string, string>): Promise<WebApi> {
    const org = normalizeOrgUrl(organization);
    const authHeader = headers?.Authorization || headers?.authorization;
    const bearer = tryExtractBearerToken(authHeader);
    const pat = bearer ? undefined : tryExtractPatFromBasicHeader(authHeader);

    if (bearer) {
        const handler = azdev.getBearerHandler(bearer);
        return new azdev.WebApi(org, handler);
    }
    if (pat) {
        const handler = azdev.getPersonalAccessTokenHandler(pat);
        return new azdev.WebApi(org, handler);
    }

    throw new Error('Unable to create ADO SDK client: Authorization header must be Bearer or Basic(PAT).');
}

export interface AdoProjectPullRequestTextSearchIteratorOptions extends AdoProjectPullRequestIteratorOptions {
    /** Server-side text filter (ADO searchCriteria.searchText). */
    searchText: string;
}

/**
 * SDK-based PR iterator using the typed-rest-client inside azure-devops-node-api.
 * Fetches PRs matching `searchCriteria.searchText` across ALL statuses and ALL branches.
 */
export async function* iterateProjectPullRequestsBySearchTextSdk(
    organization: string,
    project: string,
    headers: Record<string, string>,
    token: vscode.CancellationToken,
    options: AdoProjectPullRequestTextSearchIteratorOptions
): AsyncGenerator<AdoPullRequestRef, void, void> {
    const org = normalizeOrgUrl(organization);
    const searchText = (options.searchText || '').trim();
    if (!searchText) return;

    const hardLimit = Math.max(1, Math.min(options.perProjectLimit, 200_000));
    const pageSize = getConfiguredPrFetchPageSize(hardLimit);
    const cutoffMs = typeof options.cutoffMs === 'number' ? options.cutoffMs : undefined;
    const stopAtMs = options.stopAtOrBeforeCreationDateUtc ? Date.parse(options.stopAtOrBeforeCreationDateUtc) : NaN;
    const stopAtValid = Number.isFinite(stopAtMs);

    const debug = (event: string, data?: any) => {
        try { options.onDebug?.({ event, data }); } catch { /* ignore */ }
    };

    if (token.isCancellationRequested) return;

    let webApi: WebApi;
    try {
        webApi = await getWebApiFromHeaders(org, headers);
    } catch (e) {
        debug('sdkSearch.init.error', { error: e instanceof Error ? { message: e.message } : String(e) });
        throw e;
    }

    const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

    const fetchWithRetry = async (args: { skip?: number; continuationToken?: string }) => {
        const maxAttempts = 4;
        let lastErr: any;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            if (token.isCancellationRequested) throw new Error('Cancelled');

            const url = new URL(`${org}/${encodeAdoPathSegment(project)}/_apis/git/pullrequests`);
            // Use preview API when using searchText.
            url.searchParams.set('api-version', '7.1-preview.1');
            url.searchParams.set('searchCriteria.status', 'all');
            url.searchParams.set('searchCriteria.searchText', searchText);
            url.searchParams.set('searchCriteria.top', String(pageSize));

            if (args.continuationToken) {
                url.searchParams.set('continuationToken', args.continuationToken);
            } else {
                url.searchParams.set('searchCriteria.skip', String(Math.max(0, args.skip ?? 0)));
            }

            try {
                const res: any = await (webApi as any).rest.get(url.toString());
                const continuation = res?.headers?.['x-ms-continuationtoken'] ?? res?.headers?.['X-MS-ContinuationToken'] ?? undefined;
                const json = res?.result as { value?: any[] };
                return { url: url.toString(), json, continuation };
            } catch (e) {
                lastErr = e;
                debug('sdkSearch.page.fetch.error', {
                    attempt,
                    maxAttempts,
                    skip: args.skip,
                    continuationTokenPresent: Boolean(args.continuationToken),
                    error: e instanceof Error ? { message: e.message } : String(e)
                });
                const backoff = Math.min(8000, 250 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 200);
                await sleep(backoff);
            }
        }
        throw lastErr;
    };

    let fetched = 0;
    let mode: 'unknown' | 'skip' | 'continuation' = 'unknown';
    let continuationToken: string | undefined;
    let prevSignature: string | undefined;
    let sameSignaturePages = 0;

    debug('sdkSearch.paging.start', { project, pageSize, hardLimit });

    let skip = 0;
    while (fetched < hardLimit) {
        if (token.isCancellationRequested) return;

        const usingContinuation = mode === 'continuation' || Boolean(continuationToken);
        const args = usingContinuation ? { continuationToken } : { skip };

        let resp: { url: string; json: { value?: any[] }; continuation?: string };
        try {
            resp = await fetchWithRetry(args);
        } catch (e) {
            debug('sdkSearch.page.fetch.fatal', {
                mode,
                skip,
                continuationTokenPresent: Boolean(continuationToken),
                error: e instanceof Error ? { message: e.message, stack: e.stack } : String(e)
            });
            throw e;
        }

        if (mode === 'unknown') {
            if (resp.continuation) {
                mode = 'continuation';
                continuationToken = resp.continuation;
            } else {
                mode = 'skip';
            }
            debug('sdkSearch.paging.mode', { mode, firstContinuationPresent: Boolean(resp.continuation) });
        } else if (mode === 'continuation') {
            continuationToken = resp.continuation;
        } else if (mode === 'skip' && resp.continuation) {
            // Some ADO endpoints start returning continuation tokens only after a few pages.
            // If we stay in skip mode, skip may be ignored and we can receive repeated pages.
            mode = 'continuation';
            continuationToken = resp.continuation;
            debug('sdkSearch.paging.mode.switchToContinuation', { skip, continuationTokenPresent: true });
        }

        const items = resp.json.value ?? [];
        if (!items.length) {
            debug('sdkSearch.paging.stop.emptyPage', { mode, skip, continuationTokenPresent: Boolean(continuationToken) });
            return;
        }

        const firstId = Number(items[0]?.pullRequestId);
        const lastId = Number(items[items.length - 1]?.pullRequestId);
        const signature = `${firstId}|${lastId}|${items.length}`;
        if (signature === prevSignature) {
            sameSignaturePages++;
        } else {
            sameSignaturePages = 0;
            prevSignature = signature;
        }

        debug('sdkSearch.page.fetched', {
            mode,
            skip,
            items: items.length,
            firstId: Number.isFinite(firstId) ? firstId : undefined,
            lastId: Number.isFinite(lastId) ? lastId : undefined,
            continuationTokenPresent: Boolean(resp.continuation),
            sameSignaturePages
        });

        // Some ADO tenants ignore skip and/or return unstable continuation behavior, which can cause
        // repeated identical pages (infinite loop risk). In query-scoped search we prefer returning
        // partial results from already-fetched pages over failing or falling back to full project scans.
        if (sameSignaturePages >= 2) {
            debug('sdkSearch.paging.unstable.stop', {
                project,
                mode,
                skip,
                continuationTokenPresent: Boolean(continuationToken),
                signature,
                sameSignaturePages
            });
            return;
        }

        for (const pr of items) {
            if (token.isCancellationRequested) return;
            if (fetched >= hardLimit) return;

            const prId = Number(pr?.pullRequestId);
            const repoId = String(pr?.repository?.id ?? '');
            const repoName = String(pr?.repository?.name ?? '');
            const title = String(pr?.title ?? '');
            if (!Number.isFinite(prId) || !repoId || !title) continue;

            const webUrl = typeof pr?._links?.web?.href === 'string' ? pr._links.web.href : undefined;
            const creationDate = typeof pr?.creationDate === 'string' ? pr.creationDate : undefined;
            const createdMs = creationDate ? Date.parse(creationDate) : NaN;

            if (cutoffMs !== undefined && Number.isFinite(createdMs) && createdMs < cutoffMs) return;
            if (stopAtValid && Number.isFinite(createdMs) && createdMs <= stopAtMs) return;

            fetched++;
            if (fetched % 25 === 0 || fetched === 1) {
                try { options.onProgress?.({ fetchedInProject: fetched, perProjectLimit: hardLimit }); } catch { /* ignore */ }
            }

            yield {
                organization: org,
                project,
                repoId,
                repoName,
                pullRequestId: prId,
                title,
                description: typeof pr?.description === 'string' ? pr.description : undefined,
                status: typeof pr?.status === 'string' ? pr.status : undefined,
                createdBy: pr?.createdBy ? {
                    displayName: pr.createdBy.displayName,
                    uniqueName: pr.createdBy.uniqueName,
                    id: pr.createdBy.id
                } : undefined,
                creationDate,
                url: pr?.url,
                webUrl
            };
        }

        // In skip mode, never assume "items < requested pageSize" means last page.
        // Some ADO tenants cap results per request (e.g., always returning 100) even when top is higher.
        // We stop only when the next request returns an empty page.
        if (mode === 'skip') {
            skip += items.length;
        }

        if (mode === 'continuation' && !continuationToken) {
            debug('sdkSearch.paging.stop.noContinuationToken', { mode, skip });
            return;
        }
    }
}

/**
 * SDK-based PR iterator (azure-devops-node-api). Intended for A/B comparisons against REST paging.
 */
export async function* iterateProjectPullRequestsSdk(
    organization: string,
    project: string,
    headers: Record<string, string>,
    token: vscode.CancellationToken,
    options: AdoProjectPullRequestIteratorOptions
): AsyncGenerator<AdoPullRequestRef, void, void> {
    const org = normalizeOrgUrl(organization);
    const hardLimit = Math.max(1, Math.min(options.perProjectLimit, 200_000));
    const pageSize = getConfiguredPrFetchPageSize(hardLimit);
    const cutoffMs = typeof options.cutoffMs === 'number' ? options.cutoffMs : undefined;
    const stopAtMs = options.stopAtOrBeforeCreationDateUtc ? Date.parse(options.stopAtOrBeforeCreationDateUtc) : NaN;
    const stopAtValid = Number.isFinite(stopAtMs);

    const debug = (event: string, data?: any) => {
        try { options.onDebug?.({ event, data }); } catch { /* ignore */ }
    };

    // Lazy init so we don't create the client if the token is already cancelled.
    if (token.isCancellationRequested) return;

    let git: GitApi.IGitApi;
    try {
        git = await getGitApiFromHeaders(org, headers);
    } catch (e) {
        debug('sdk.init.error', { error: e instanceof Error ? { message: e.message } : String(e) });
        throw e;
    }

    // NOTE: We keep the same safety checks as the REST path.
    let fetched = 0;
    let prevSignature: string | undefined;
    let sameSignaturePages = 0;

    // Some ADO APIs are eventually consistent; retries here can help reduce transient failures.
    const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
    const fetchWithRetry = async (skip: number): Promise<any[]> => {
        const maxAttempts = 4;
        let lastErr: any;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            if (token.isCancellationRequested) throw new Error('Cancelled');
            try {
                // Use search criteria similar to REST: status=all.
                const criteria: GitInterfaces.GitPullRequestSearchCriteria = { status: GitInterfaces.PullRequestStatus.All };
                // IGitApi.getPullRequestsByProject(project, criteria, maxCommentLength?, skip?, top?)
                const prs = await git.getPullRequestsByProject(project, criteria, undefined, skip, pageSize);
                return Array.isArray(prs) ? prs : [];
            } catch (e) {
                lastErr = e;
                debug('sdk.page.fetch.error', {
                    attempt,
                    maxAttempts,
                    skip,
                    error: e instanceof Error ? { message: e.message } : String(e)
                });
                const backoff = Math.min(8000, 250 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 200);
                await sleep(backoff);
            }
        }
        throw lastErr;
    };

    debug('sdk.paging.start', { project, pageSize, hardLimit });

    let skip = 0;
    while (fetched < hardLimit) {
        if (token.isCancellationRequested) return;

        let items: any[];
        try {
            items = await fetchWithRetry(skip);
        } catch (e) {
            debug('sdk.page.fetch.fatal', {
                skip,
                error: e instanceof Error ? { message: e.message, stack: e.stack } : String(e)
            });
            throw e;
        }

        if (!items.length) {
            debug('sdk.paging.stop.emptyPage', { skip });
            return;
        }

        const firstId = Number(items[0]?.pullRequestId);
        const lastId = Number(items[items.length - 1]?.pullRequestId);
        const signature = `${firstId}|${lastId}|${items.length}`;
        if (signature === prevSignature) {
            sameSignaturePages++;
        } else {
            sameSignaturePages = 0;
            prevSignature = signature;
        }
        debug('sdk.page.fetched', {
            skip,
            items: items.length,
            firstId: Number.isFinite(firstId) ? firstId : undefined,
            lastId: Number.isFinite(lastId) ? lastId : undefined,
            sameSignaturePages
        });

        if (sameSignaturePages >= 2) {
            throw new Error(`ADO PR paging appears unstable/ignored for project '${project}' even via SDK (received identical pages repeatedly with skip=${skip}).`);
        }

        for (const pr of items) {
            if (token.isCancellationRequested) return;
            if (fetched >= hardLimit) return;

            const prId = Number(pr?.pullRequestId);
            const repoId = String(pr?.repository?.id ?? '');
            const repoName = String(pr?.repository?.name ?? '');
            const title = String(pr?.title ?? '');
            if (!Number.isFinite(prId) || !repoId || !title) continue;

            const webUrl = typeof pr?._links?.web?.href === 'string' ? pr._links.web.href : undefined;
            const creationDate = typeof pr?.creationDate === 'string' ? pr.creationDate : undefined;
            const createdMs = creationDate ? Date.parse(creationDate) : NaN;

            if (cutoffMs !== undefined && Number.isFinite(createdMs) && createdMs < cutoffMs) return;
            if (stopAtValid && Number.isFinite(createdMs) && createdMs <= stopAtMs) return;

            fetched++;
            if (fetched % 25 === 0 || fetched === 1) {
                try { options.onProgress?.({ fetchedInProject: fetched, perProjectLimit: hardLimit }); } catch { /* ignore */ }
            }

            yield {
                organization: org,
                project,
                repoId,
                repoName,
                pullRequestId: prId,
                title,
                description: typeof pr?.description === 'string' ? pr.description : undefined,
                status: typeof pr?.status === 'string' ? pr.status : undefined,
                createdBy: pr?.createdBy ? {
                    displayName: pr.createdBy.displayName,
                    uniqueName: pr.createdBy.uniqueName,
                    id: pr.createdBy.id
                } : undefined,
                creationDate,
                url: pr?.url,
                webUrl
            };
        }

        // Never assume "items < requested pageSize" means last page.
        // Some ADO tenants cap results per request even when `top` is higher.
        // We stop only when the next request returns an empty page.
        skip += items.length;
    }
}

/**
 * Streams PRs for a given project (newest-first), with optional stop conditions.
 * Useful for incremental indexing so we don't page older PRs we already indexed.
 */
export async function* iterateProjectPullRequests(
    organization: string,
    project: string,
    headers: Record<string, string>,
    token: vscode.CancellationToken,
    options: AdoProjectPullRequestIteratorOptions
): AsyncGenerator<AdoPullRequestRef, void, void> {
    const org = normalizeOrgUrl(organization);
    // Safety ceiling to avoid runaway indexing for very large projects.
    // Keep this aligned with default extension settings (which can be higher than 10k).
    const hardLimit = Math.max(1, Math.min(options.perProjectLimit, 200_000));
    const pageSize = getConfiguredPrFetchPageSize(hardLimit);
    const cutoffMs = typeof options.cutoffMs === 'number' ? options.cutoffMs : undefined;
    const stopAtMs = options.stopAtOrBeforeCreationDateUtc ? Date.parse(options.stopAtOrBeforeCreationDateUtc) : NaN;
    const stopAtValid = Number.isFinite(stopAtMs);

    const debug = (event: string, data?: any) => {
        try { options.onDebug?.({ event, data }); } catch { /* ignore */ }
    };

    const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

    const fetchPageWithHeaders = async (url: string): Promise<{ json: { value?: any[] }; continuation?: string }> => {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30_000);
        token.onCancellationRequested(() => controller.abort());
        try {
            const res = await fetch(url, { method: 'GET', headers, signal: controller.signal });
            if (!res.ok) {
                const text = await res.text().catch(() => '');
                throw new Error(`ADO request failed: ${res.status} ${res.statusText} (${url})${text ? `\n${text}` : ''}`);
            }
            const continuation = res.headers.get('x-ms-continuationtoken') ?? undefined;
            const json = await res.json() as { value?: any[] };
            return { json, continuation };
        } finally {
            clearTimeout(timeout);
        }
    };

    const buildUrl = (args: { skip?: number; continuationToken?: string }) => {
        const url = new URL(`${org}/${encodeAdoPathSegment(project)}/_apis/git/pullrequests`);
        url.searchParams.set('api-version', '7.0');
        url.searchParams.set('searchCriteria.status', 'all');
        url.searchParams.set('searchCriteria.top', String(pageSize));
        if (args.continuationToken) {
            url.searchParams.set('continuationToken', args.continuationToken);
        } else {
            url.searchParams.set('searchCriteria.skip', String(Math.max(0, args.skip ?? 0)));
        }
        return url.toString();
    };

    const fetchWithRetry = async (args: { skip?: number; continuationToken?: string }) => {
        const maxAttempts = 4;
        let lastErr: any;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            if (token.isCancellationRequested) throw new Error('Cancelled');
            const url = buildUrl(args);
            try {
                const res = await fetchPageWithHeaders(url);
                return { url, ...res };
            } catch (e) {
                lastErr = e;
                debug('page.fetch.error', {
                    attempt,
                    maxAttempts,
                    skip: args.skip,
                    continuationTokenPresent: Boolean(args.continuationToken),
                    error: e instanceof Error ? { message: e.message } : String(e)
                });
                // Exponential backoff with jitter (best-effort).
                const backoff = Math.min(8000, 250 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 200);
                await sleep(backoff);
            }
        }
        throw lastErr;
    };

    let fetched = 0;
    let mode: 'unknown' | 'skip' | 'continuation' = 'unknown';
    let continuationToken: string | undefined;
    let prevSignature: string | undefined;
    let sameSignaturePages = 0;

    let skip = 0;
    while (fetched < hardLimit) {
        if (token.isCancellationRequested) return;

        const usingContinuation = mode === 'continuation' || Boolean(continuationToken);
        const args = usingContinuation
            ? { continuationToken }
            : { skip };

        let resp: { url: string; json: { value?: any[] }; continuation?: string };
        try {
            resp = await fetchWithRetry(args);
        } catch (e) {
            // Previously we returned silently on paging errors; that's what made runs end "abruptly".
            // Surface the error so callers see the failure and debug logs capture context.
            debug('page.fetch.fatal', {
                mode,
                skip,
                continuationTokenPresent: Boolean(continuationToken),
                error: e instanceof Error ? { message: e.message, stack: e.stack } : String(e)
            });
            throw e;
        }

        if (mode === 'unknown') {
            if (resp.continuation) {
                mode = 'continuation';
                continuationToken = resp.continuation;
            } else {
                mode = 'skip';
            }
            debug('paging.mode', { mode, firstContinuationPresent: Boolean(resp.continuation) });
        } else if (mode === 'continuation') {
            continuationToken = resp.continuation;
        } else if (mode === 'skip' && resp.continuation) {
            // Some ADO endpoints start returning continuation tokens only after a few pages.
            // If we stay in skip mode, skip may be ignored and we can receive repeated pages.
            mode = 'continuation';
            continuationToken = resp.continuation;
            debug('paging.mode.switchToContinuation', { skip, continuationTokenPresent: true });
        }

        const items = resp.json.value ?? [];
        if (!items.length) {
            debug('paging.stop.emptyPage', { mode, skip, continuationTokenPresent: Boolean(continuationToken) });
            return;
        }

        const firstId = Number(items[0]?.pullRequestId);
        const lastId = Number(items[items.length - 1]?.pullRequestId);
        const signature = `${firstId}|${lastId}|${items.length}`;
        if (signature === prevSignature) {
            sameSignaturePages++;
        } else {
            sameSignaturePages = 0;
            prevSignature = signature;
        }
        debug('page.fetched', {
            mode,
            skip,
            items: items.length,
            firstId: Number.isFinite(firstId) ? firstId : undefined,
            lastId: Number.isFinite(lastId) ? lastId : undefined,
            continuationTokenPresent: Boolean(resp.continuation),
            sameSignaturePages
        });

        // If skip paging is ignored by server, we can keep receiving the same page forever.
        // Detect this and stop with a clear error instead of producing mostly "already indexed" skips.
        if (mode === 'skip' && sameSignaturePages >= 2) {
            throw new Error(`ADO PR paging appears unstable/ignored for project '${project}' (received identical pages repeatedly with skip=${skip}). Try reducing micy.prs.indexPerProjectLimit or use a smaller time window.`);
        }

        for (const pr of items) {
            if (token.isCancellationRequested) return;
            if (fetched >= hardLimit) return;

            const prId = Number(pr?.pullRequestId);
            const repoId = String(pr?.repository?.id ?? '');
            const repoName = String(pr?.repository?.name ?? '');
            const title = String(pr?.title ?? '');
            if (!Number.isFinite(prId) || !repoId || !title) continue;

            const webUrl = typeof pr?._links?.web?.href === 'string' ? pr._links.web.href : undefined;
            const creationDate = typeof pr?.creationDate === 'string' ? pr.creationDate : undefined;
            const createdMs = creationDate ? Date.parse(creationDate) : NaN;

            // Stop conditions (best-effort: assumes ADO returns newest-first).
            if (cutoffMs !== undefined && Number.isFinite(createdMs) && createdMs < cutoffMs) return;
            if (stopAtValid && Number.isFinite(createdMs) && createdMs <= stopAtMs) return;

            fetched++;
            if (fetched % 25 === 0 || fetched === 1) {
                try { options.onProgress?.({ fetchedInProject: fetched, perProjectLimit: hardLimit }); } catch { /* ignore */ }
            }

            yield {
                organization: org,
                project,
                repoId,
                repoName,
                pullRequestId: prId,
                title,
                description: typeof pr?.description === 'string' ? pr.description : undefined,
                status: typeof pr?.status === 'string' ? pr.status : undefined,
                createdBy: pr?.createdBy ? {
                    displayName: pr.createdBy.displayName,
                    uniqueName: pr.createdBy.uniqueName,
                    id: pr.createdBy.id
                } : undefined,
                creationDate,
                url: pr?.url,
                webUrl
            };
        }

        // In skip mode, never assume "items < requested pageSize" means last page.
        // Some ADO tenants cap results per request even when `$top` is higher.
        // We stop only when the next request returns an empty page.
        if (mode === 'skip') {
            skip += items.length;
        }

        // Continuation paging ends when token is absent.
        if (mode === 'continuation' && !continuationToken) {
            debug('paging.stop.noContinuationToken', { mode, skip });
            return;
        }
    }
}

async function listProjectPullRequests(
    organization: string,
    project: string,
    headers: Record<string, string>,
    token: vscode.CancellationToken,
    perProjectLimit: number,
    searchText?: string
): Promise<AdoPullRequestRef[]> {
    const org = normalizeOrgUrl(organization);
    // ADO supports paging via skip/top; allow higher per-project limits for date-window indexing.
    // Keep a safety ceiling to avoid runaway indexing across very large projects.
    const hardLimit = Math.max(1, Math.min(perProjectLimit, 200_000));
    const pageSize = getConfiguredPrFetchPageSize(hardLimit);

    const fetchPage = async (skip: number, text?: string) => {
        const url = new URL(`${org}/${encodeAdoPathSegment(project)}/_apis/git/pullrequests`);
        // Use a preview API when using searchText (some tenants gate this).
        const apiVersion = (text && text.trim()) ? '7.1-preview.1' : '7.0';
        url.searchParams.set('api-version', apiVersion);
        url.searchParams.set('searchCriteria.status', 'all');
        url.searchParams.set('searchCriteria.top', String(pageSize));
        url.searchParams.set('searchCriteria.skip', String(Math.max(0, skip)));
        if (text && text.trim()) {
            url.searchParams.set('searchCriteria.searchText', text.trim());
        }
        return await fetchJson<{ value?: any[] }>(url.toString(), headers, token);
    };

    // First try paged search using searchText (higher recall for relevant PRs). If unsupported, fall back.
    let useSearchText = Boolean(searchText && searchText.trim());
    let skipSupported = true;

    const allRaw: any[] = [];
    let skip = 0;
    while (allRaw.length < hardLimit) {
        let page: { value?: any[] };
        try {
            page = await fetchPage(skip, useSearchText ? searchText : undefined);
        } catch {
            // If skip or searchText not supported, degrade gracefully.
            if (useSearchText) {
                useSearchText = false;
                skip = 0; // restart loop at 0
                allRaw.length = 0;
                continue;
            }
            if (skipSupported) {
                skipSupported = false;
                // Try once without skip (single page only).
                try {
                    const url = new URL(`${org}/${encodeAdoPathSegment(project)}/_apis/git/pullrequests`);
                    url.searchParams.set('api-version', '7.0');
                    url.searchParams.set('searchCriteria.status', 'all');
                    url.searchParams.set('searchCriteria.top', String(pageSize));
                    const once = await fetchJson<{ value?: any[] }>(url.toString(), headers, token);
                    page = once;
                } catch {
                    break;
                }
            } else {
                break;
            }
        }

        const items = page.value ?? [];
        if (!items.length) break;
        allRaw.push(...items);

        if (!skipSupported) break;

        // Never assume "items < requested pageSize" means last page.
        // Some ADO tenants cap results per request even when `$top` is higher.
        skip += items.length;
    }

    const data = { value: allRaw.slice(0, hardLimit) };

    const prs: AdoPullRequestRef[] = [];
    for (const pr of data.value ?? []) {
        const prId = Number(pr?.pullRequestId);
        const repoId = String(pr?.repository?.id ?? '');
        const repoName = String(pr?.repository?.name ?? '');
        const title = String(pr?.title ?? '');
        if (!Number.isFinite(prId) || !repoId || !title) continue;

        const webUrl = typeof pr?._links?.web?.href === 'string' ? pr._links.web.href : undefined;

        prs.push({
            organization: org,
            project,
            repoId,
            repoName,
            pullRequestId: prId,
            title,
            description: typeof pr?.description === 'string' ? pr.description : undefined,
            status: typeof pr?.status === 'string' ? pr.status : undefined,
            createdBy: pr?.createdBy ? {
                displayName: pr.createdBy.displayName,
                uniqueName: pr.createdBy.uniqueName,
                id: pr.createdBy.id
            } : undefined,
            creationDate: pr?.creationDate,
            url: pr?.url,
            webUrl
        });
    }

    // Newest first.
    prs.sort((a, b) => (Date.parse(b.creationDate ?? '') || 0) - (Date.parse(a.creationDate ?? '') || 0));
    return prs.slice(0, Math.max(1, hardLimit));
}

export async function searchPullRequestsAcrossProjects(
    organization: string,
    headers: Record<string, string>,
    query: string,
    token: vscode.CancellationToken,
    options?: AdoPullRequestSearchOptions
): Promise<AdoPullRequestSearchHit[]> {
    const maxProjects = options?.maxProjects;
    const perProjectPrLimit = options?.perProjectPrLimit ?? 200;
    // Default widened to improve recall; callers may still narrow this.
    const maxAgeDays = options?.maxAgeDays ?? 730;
    const maxResults = options?.maxResults ?? 10;

    const { all: queryTokens, strong: strongTokens } = buildSearchTokens(query);
    const searchText = buildSearchTextFromTokens(strongTokens.length ? strongTokens : queryTokens);

    const seedOrg = normalizeOrgUrl(organization);
    const allProjects = await listProjects(seedOrg, headers, token);
    const projects = typeof maxProjects === 'number' ? allProjects.slice(0, Math.max(1, maxProjects)) : allProjects;
    const orgProjectPairs = projects.map(p => ({ org: seedOrg, project: p.name }));

    // Strategy:
    // 1) If we have a meaningful searchText, do a cheap global sweep across ALL projects using searchText.
    //    This is high-recall for distinctive terms and avoids paging huge projects.
    // 2) If that yields too few candidates (e.g., searchText unsupported), fall back to broader listing.
    const hasSearchText = Boolean(searchText && searchText.trim());
    const sweepLimit = Math.max(50, Math.min(150, perProjectPrLimit));

    const sweep = await runPool(orgProjectPairs, 8, async (p) => {
        if (!hasSearchText) return [] as AdoPullRequestRef[];
        try {
            return await listProjectPullRequests(p.org, p.project, headers, token, sweepLimit, searchText);
        } catch {
            return [] as AdoPullRequestRef[];
        }
    });

    let candidates = sweep.flat();
    const minCandidates = Math.max(25, Math.min(200, maxResults * 20));
    if (candidates.length < minCandidates) {
        const broad = await runPool(orgProjectPairs, 5, async (p) => {
            try {
                return await listProjectPullRequests(p.org, p.project, headers, token, perProjectPrLimit, undefined);
            } catch {
                return [] as AdoPullRequestRef[];
            }
        });
        candidates = broad.flat();
    }
    const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;

    const tokenWeights = computeTokenWeights(queryTokens, candidates);

    const hits: AdoPullRequestSearchHit[] = [];
    for (const pr of candidates) {
        const created = pr.creationDate ? Date.parse(pr.creationDate) : NaN;
        if (Number.isFinite(created) && created < cutoff) continue;

        const { score, highlights } = computeScore(queryTokens, pr, tokenWeights);
        if (score > 0) {
            hits.push({ pr, score, highlights });
        }
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, Math.max(1, maxResults));
}

/**
 * List recent PRs across accessible projects.
 * Intended for building local indexes (embeddings/semantic search) without relying on ADO server-side search.
 */
export async function listPullRequestsAcrossProjects(
    organization: string,
    headers: Record<string, string>,
    token: vscode.CancellationToken,
    options?: AdoPullRequestListOptions
): Promise<AdoPullRequestRef[]> {
    const maxProjects = options?.maxProjects;
    const perProjectPrLimit = options?.perProjectPrLimit ?? 200;
    const maxAgeDays = options?.maxAgeDays ?? 730;
    // maxTotal <= 0 means "no cap" (useful when maxAgeDays defines the window).
    const defaultMaxTotal = Math.max(200, Math.min(2000, perProjectPrLimit * 5));
    const rawMaxTotal = options?.maxTotal;
    const maxTotal = typeof rawMaxTotal === 'number' ? rawMaxTotal : defaultMaxTotal;

    const seedOrg = normalizeOrgUrl(organization);
    const allProjects = await listProjects(seedOrg, headers, token);
    const projects = typeof maxProjects === 'number' ? allProjects.slice(0, Math.max(1, maxProjects)) : allProjects;
    const orgProjectPairs = projects.map(p => ({ org: seedOrg, project: p.name }));

    const listed = await runPool(orgProjectPairs, 5, async (p) => {
        try {
            return await listProjectPullRequests(p.org, p.project, headers, token, perProjectPrLimit, undefined);
        } catch {
            return [] as AdoPullRequestRef[];
        }
    });

    const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
    const unique = new Map<string, AdoPullRequestRef>();
    for (const pr of listed.flat()) {
        const created = pr.creationDate ? Date.parse(pr.creationDate) : NaN;
        if (Number.isFinite(created) && created < cutoff) continue;
        const key = `${pr.project}/${pr.repoId}/${pr.pullRequestId}`;
        if (!unique.has(key)) unique.set(key, pr);
    }

    const all = Array.from(unique.values());
    all.sort((a, b) => (Date.parse(b.creationDate ?? '') || 0) - (Date.parse(a.creationDate ?? '') || 0));

    if (typeof maxTotal === 'number' && maxTotal <= 0) {
        return all;
    }

    return all.slice(0, Math.max(1, maxTotal));
}

export interface AdoPrChangedFile {
    path: string;
    changeType?: string;
}

export async function getPullRequestChangedFiles(
    pr: AdoPullRequestRef,
    headers: Record<string, string>,
    token: vscode.CancellationToken
): Promise<AdoPrChangedFile[]> {
    const org = normalizeOrgUrl(pr.organization);
    const base = `${org}/${encodeURIComponent(pr.project)}/_apis/git/repositories/${encodeURIComponent(pr.repoId)}/pullRequests/${pr.pullRequestId}`;

    const iterations = await fetchJson<{ value?: Array<{ id: number }> }>(`${base}/iterations?api-version=7.0`, headers, token);
    const lastIterationId = (iterations.value ?? []).map(v => v.id).filter(n => typeof n === 'number').sort((a, b) => b - a)[0];
    if (!lastIterationId) return [];

    const changes = await fetchJson<{ changes?: Array<{ changeType?: string; item?: { path?: string } }> }>(`${base}/iterations/${lastIterationId}/changes?api-version=7.0&$top=200`, headers, token);

    const files: AdoPrChangedFile[] = [];
    for (const c of changes.changes ?? []) {
        const path = c?.item?.path;
        if (typeof path === 'string' && path.trim()) {
            files.push({ path, changeType: c.changeType });
        }
    }

    // De-dupe
    const seen = new Set<string>();
    return files.filter(f => {
        const key = f.path;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

export async function getPullRequestSourceCommitId(
    pr: AdoPullRequestRef,
    headers: Record<string, string>,
    token: vscode.CancellationToken
): Promise<string | undefined> {
    const org = normalizeOrgUrl(pr.organization);
    const url = `${org}/${encodeURIComponent(pr.project)}/_apis/git/repositories/${encodeURIComponent(pr.repoId)}/pullRequests/${pr.pullRequestId}?api-version=7.0`;
    const details = await fetchJson<any>(url, headers, token);
    const commitId = details?.lastMergeSourceCommit?.commitId;
    return typeof commitId === 'string' && commitId.trim() ? commitId.trim() : undefined;
}

export async function getRepositoryItemContent(
    pr: AdoPullRequestRef,
    path: string,
    commitId: string,
    headers: Record<string, string>,
    token: vscode.CancellationToken
): Promise<string | undefined> {
    const org = normalizeOrgUrl(pr.organization);
    const url = new URL(`${org}/${encodeURIComponent(pr.project)}/_apis/git/repositories/${encodeURIComponent(pr.repoId)}/items`);
    url.searchParams.set('api-version', '7.0');
    url.searchParams.set('path', path);
    url.searchParams.set('includeContent', 'true');
    url.searchParams.set('versionDescriptor.version', commitId);
    url.searchParams.set('versionDescriptor.versionType', 'commit');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    token.onCancellationRequested(() => controller.abort());

    try {
        const res = await fetch(url.toString(), {
            method: 'GET',
            headers,
            signal: controller.signal
        });
        if (!res.ok) {
            return undefined;
        }

        const contentType = res.headers.get('content-type') ?? '';
        if (/application\/json/i.test(contentType)) {
            const json = await res.json().catch(() => undefined) as any;
            const content = json?.content;
            return typeof content === 'string' ? content : undefined;
        }

        return await res.text();
    } finally {
        clearTimeout(timeout);
    }
}
