import * as vscode from 'vscode';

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
        const url = `${org}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(name)}?api-version=7.0`;
        const repo = await fetchJson<any>(url, headers, token);
        const id = repo?.id;
        return typeof id === 'string' && id.trim() ? id.trim() : undefined;
    } catch {
        // Fall through.
    }

    // Fallback: list repositories and match by name.
    try {
        const url = `${org}/${encodeURIComponent(project)}/_apis/git/repositories?api-version=7.0`;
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
    const url = `${org}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repoId)}/pullRequests/${pullRequestId}?api-version=7.0`;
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

async function listProjects(organization: string, headers: Record<string, string>, token: vscode.CancellationToken): Promise<AdoProjectRef[]> {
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

async function listProjectPullRequests(
    organization: string,
    project: string,
    headers: Record<string, string>,
    token: vscode.CancellationToken,
    perProjectLimit: number,
    searchText?: string
): Promise<AdoPullRequestRef[]> {
    const org = normalizeOrgUrl(organization);
    const hardLimit = Math.max(1, Math.min(perProjectLimit, 1000));
    const pageSize = Math.max(1, Math.min(100, hardLimit));

    const fetchPage = async (skip: number, text?: string) => {
        const url = new URL(`${org}/${encodeURIComponent(project)}/_apis/git/pullrequests`);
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
    for (let skip = 0; allRaw.length < hardLimit; skip += pageSize) {
        let page: { value?: any[] };
        try {
            page = await fetchPage(skip, useSearchText ? searchText : undefined);
        } catch {
            // If skip or searchText not supported, degrade gracefully.
            if (useSearchText) {
                useSearchText = false;
                skip = -pageSize; // restart loop at 0
                allRaw.length = 0;
                continue;
            }
            if (skipSupported) {
                skipSupported = false;
                // Try once without skip (single page only).
                try {
                    const url = new URL(`${org}/${encodeURIComponent(project)}/_apis/git/pullrequests`);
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
        allRaw.push(...items);

        if (!skipSupported) break;
        if (items.length < pageSize) break;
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

    if (!candidates.length) {
        // Fallback: broad listing (still bounded) if searchText isn't supported/returns nothing.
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
    const maxTotal = options?.maxTotal ?? Math.max(200, Math.min(2000, perProjectPrLimit * 5));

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
