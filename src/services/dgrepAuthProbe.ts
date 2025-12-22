import * as vscode from 'vscode';

export interface DGrepAuthChallengeInfo {
    url: string;
    status?: number;
    wwwAuthenticate?: string;
    redirectLocation?: string;
    authorizationUri?: string;
    resourceId?: string;
    tenantId?: string;
    suggestedScopes?: string[];
    error?: string;
}

function extractAuthHeaderParam(input: string, key: string): string | undefined {
    // Handles both quoted and unquoted forms:
    //   key="value"  OR  key=value
    const regex = new RegExp(`${key}\s*=\s*(?:"([^"]+)"|([^,\s]+))`, 'i');
    const match = input.match(regex);
    return (match?.[1] ?? match?.[2])?.trim();
}

function looksLikeGuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function looksLikeAadAuthorizeUrl(url: string): boolean {
    return /https?:\/\/login\.microsoftonline\.com\//i.test(url) && /\/oauth2\/v2\.0\/authorize/i.test(url);
}

function extractTenantIdFromAadAuthorizeUrl(url: string): string | undefined {
    try {
        const u = new URL(url);
        const parts = u.pathname.split('/').filter(Boolean);
        // Expected: /{tenant}/oauth2/v2.0/authorize
        const tenant = parts[0];
        return tenant ? decodeURIComponent(tenant) : undefined;
    } catch {
        return undefined;
    }
}

function extractScopesFromAadAuthorizeUrl(url: string): string[] | undefined {
    try {
        const u = new URL(url);
        const rawScope = u.searchParams.get('scope');
        if (!rawScope) return undefined;
        const scopes = rawScope
            .split(/[\s+]/g)
            .map(s => s.trim())
            .filter(Boolean);
        return scopes.length ? scopes : undefined;
    } catch {
        return undefined;
    }
}

function extractAadAuthorizeUrlFromText(input: string): string | undefined {
    const match = input.match(/https?:\/\/login\.microsoftonline\.com\/[^\s"'<>]+\/oauth2\/v2\.0\/authorize[^\s"'<>]*/i);
    return match?.[0];
}

async function tryExtractAadAuthorizeUrlFromResponse(res: Response): Promise<string | undefined> {
    // Only read the body if it looks reasonably small.
    const contentLengthRaw = res.headers.get('content-length');
    const contentLength = contentLengthRaw ? Number(contentLengthRaw) : NaN;
    if (Number.isFinite(contentLength) && contentLength > 300_000) {
        return undefined;
    }

    try {
        const text = await res.text();
        return extractAadAuthorizeUrlFromText(text);
    } catch {
        return undefined;
    }
}

/**
 * Best-effort probe of DGrep endpoint auth requirements by making an unauthenticated request
 * and parsing the WWW-Authenticate challenge.
 */
export async function probeDGrepAuthChallenge(endpoint: string, token: vscode.CancellationToken): Promise<DGrepAuthChallengeInfo> {
    const url = endpoint.trim();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    token.onCancellationRequested(() => controller.abort());

    try {
        const res = await fetch(url, {
            method: 'GET',
            redirect: 'manual',
            signal: controller.signal,
            headers: {
                'Accept': 'text/html, text/plain, */*'
            }
        });

        const wwwAuthenticate = res.headers.get('www-authenticate') ?? undefined;
        const redirectLocation = res.headers.get('location') ?? undefined;
        const contentType = res.headers.get('content-type') ?? undefined;
        const info: DGrepAuthChallengeInfo = {
            url,
            status: res.status,
            wwwAuthenticate,
            redirectLocation
        };

        // Some services respond with 302/307 to AAD authorize instead of a 401 + WWW-Authenticate.
        if (redirectLocation && looksLikeAadAuthorizeUrl(redirectLocation)) {
            info.authorizationUri = redirectLocation;
            info.tenantId = extractTenantIdFromAadAuthorizeUrl(redirectLocation);
            info.suggestedScopes = extractScopesFromAadAuthorizeUrl(redirectLocation);
            return info;
        }

        // Some stacks respond with a 200 HTML login page instead of 302/401.
        if (!wwwAuthenticate) {
            const maybeAadUrl = (
                (contentType && /text\/html/i.test(contentType))
                    ? await tryExtractAadAuthorizeUrlFromResponse(res)
                    : await tryExtractAadAuthorizeUrlFromResponse(res)
            );

            if (maybeAadUrl && looksLikeAadAuthorizeUrl(maybeAadUrl)) {
                info.authorizationUri = maybeAadUrl;
                info.tenantId = extractTenantIdFromAadAuthorizeUrl(maybeAadUrl);
                info.suggestedScopes = extractScopesFromAadAuthorizeUrl(maybeAadUrl);
                return info;
            }
        }

        if (wwwAuthenticate) {
            // Common AAD Bearer challenge fields
            info.authorizationUri = extractAuthHeaderParam(wwwAuthenticate, 'authorization_uri');
            info.resourceId = extractAuthHeaderParam(wwwAuthenticate, 'resource_id') ?? extractAuthHeaderParam(wwwAuthenticate, 'resource');

            const realm = extractAuthHeaderParam(wwwAuthenticate, 'realm');
            if (realm && looksLikeGuid(realm)) {
                info.tenantId = realm;
            }

            // If the challenge includes an AAD authorize URL, prefer deriving scopes from it.
            if (info.authorizationUri && looksLikeAadAuthorizeUrl(info.authorizationUri)) {
                info.suggestedScopes = extractScopesFromAadAuthorizeUrl(info.authorizationUri) ?? info.suggestedScopes;
                info.tenantId = info.tenantId ?? extractTenantIdFromAadAuthorizeUrl(info.authorizationUri);
            }

            // Suggest scope shapes without asserting correctness.
            if (info.resourceId) {
                if (looksLikeGuid(info.resourceId)) {
                    info.suggestedScopes = [`api://${info.resourceId}/.default`];
                } else if (/^https?:\/\//i.test(info.resourceId)) {
                    info.suggestedScopes = [`${info.resourceId.replace(/\/+$/, '')}/.default`];
                }
            }
        }

        return info;
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return {
            url,
            error: message
        };
    } finally {
        clearTimeout(timeout);
    }
}
