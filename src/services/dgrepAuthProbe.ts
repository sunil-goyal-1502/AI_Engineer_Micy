import * as vscode from 'vscode';

export interface DGrepAuthChallengeInfo {
    url: string;
    status?: number;
    wwwAuthenticate?: string;
    authorizationUri?: string;
    resourceId?: string;
    tenantId?: string;
    suggestedScopes?: string[];
    error?: string;
}

function extractQuotedValue(input: string, key: string): string | undefined {
    const regex = new RegExp(`${key}="([^"]+)"`, 'i');
    const match = input.match(regex);
    return match?.[1];
}

function looksLikeGuid(value: string): boolean {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/**
 * Best-effort probe of DGrep endpoint auth requirements by making an unauthenticated request
 * and parsing the WWW-Authenticate challenge.
 */
export async function probeDGrepAuthChallenge(endpoint: string, token: vscode.CancellationToken): Promise<DGrepAuthChallengeInfo> {
    const url = endpoint.trim();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);

    try {
        const res = await fetch(url, {
            method: 'GET',
            redirect: 'manual',
            signal: controller.signal,
            headers: {
                'Accept': 'text/plain, */*'
            }
        });

        const wwwAuthenticate = res.headers.get('www-authenticate') ?? undefined;
        const info: DGrepAuthChallengeInfo = {
            url,
            status: res.status,
            wwwAuthenticate
        };

        if (wwwAuthenticate) {
            // Common AAD Bearer challenge fields
            info.authorizationUri = extractQuotedValue(wwwAuthenticate, 'authorization_uri');
            info.resourceId = extractQuotedValue(wwwAuthenticate, 'resource_id') ?? extractQuotedValue(wwwAuthenticate, 'resource');

            const realm = extractQuotedValue(wwwAuthenticate, 'realm');
            if (realm && looksLikeGuid(realm)) {
                info.tenantId = realm;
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
