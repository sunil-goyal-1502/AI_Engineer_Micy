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

function normalizeOrgUrl(org: string): string {
    const trimmed = (org || '').trim().replace(/\/+$/, '');
    return trimmed;
}

function computeScore(query: string, pr: AdoPullRequestRef): { score: number; highlights: string[] } {
    const q = (query || '').trim().toLowerCase();
    if (!q) return { score: 0, highlights: [] };

    const terms = q.split(/\s+/g).map(t => t.trim()).filter(Boolean);
    const haystackParts: Array<[string, string]> = [
        ['title', pr.title ?? ''],
        ['description', pr.description ?? ''],
        ['repo', pr.repoName ?? ''],
        ['project', pr.project ?? ''],
        ['author', pr.createdBy?.displayName ?? pr.createdBy?.uniqueName ?? '']
    ];

    const haystack = haystackParts.map(([, v]) => v).join('\n').toLowerCase();

    let score = 0;
    const highlights: string[] = [];

    for (const term of terms) {
        if (!term) continue;
        if (haystack.includes(term)) {
            // Weight title matches higher.
            const inTitle = (pr.title ?? '').toLowerCase().includes(term);
            score += inTitle ? 6 : 3;
            if (inTitle) highlights.push(`title:${term}`);
            else highlights.push(`match:${term}`);
        }
    }

    // Slight boost for more recent PRs.
    const created = pr.creationDate ? Date.parse(pr.creationDate) : NaN;
    if (Number.isFinite(created)) {
        const ageDays = (Date.now() - created) / (24 * 60 * 60 * 1000);
        if (ageDays < 7) score += 2;
        else if (ageDays < 30) score += 1;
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
    perProjectLimit: number
): Promise<AdoPullRequestRef[]> {
    const org = normalizeOrgUrl(organization);
    const url = new URL(`${org}/${encodeURIComponent(project)}/_apis/git/pullrequests`);
    url.searchParams.set('api-version', '7.0');
    url.searchParams.set('searchCriteria.status', 'all');
    url.searchParams.set('searchCriteria.top', String(Math.max(1, Math.min(perProjectLimit, 200))));

    const data = await fetchJson<{ value?: any[] }>(url.toString(), headers, token);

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
    return prs.slice(0, Math.max(1, perProjectLimit));
}

export async function searchPullRequestsAcrossProjects(
    organization: string,
    headers: Record<string, string>,
    query: string,
    token: vscode.CancellationToken,
    options?: AdoPullRequestSearchOptions
): Promise<AdoPullRequestSearchHit[]> {
    const maxProjects = options?.maxProjects ?? 200;
    const perProjectPrLimit = options?.perProjectPrLimit ?? 100;
    const maxAgeDays = options?.maxAgeDays ?? 180;
    const maxResults = options?.maxResults ?? 10;

    const projects = (await listProjects(organization, headers, token)).slice(0, maxProjects);

    const perProject = await runPool(projects, 5, async (p) => {
        try {
            return await listProjectPullRequests(organization, p.name, headers, token, perProjectPrLimit);
        } catch {
            return [] as AdoPullRequestRef[];
        }
    });

    const candidates = perProject.flat();
    const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;

    const hits: AdoPullRequestSearchHit[] = [];
    for (const pr of candidates) {
        const created = pr.creationDate ? Date.parse(pr.creationDate) : NaN;
        if (Number.isFinite(created) && created < cutoff) continue;

        const { score, highlights } = computeScore(query, pr);
        if (score > 0) {
            hits.push({ pr, score, highlights });
        }
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, Math.max(1, maxResults));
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
