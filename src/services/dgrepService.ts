import * as cp from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import { getSecret } from './secretStorage';
import { probeDGrepAuthChallenge } from './dgrepAuthProbe';

const DGREP_TOKEN_SECRET_KEY = 'micy.dgrep.accessToken';
type DGrepAuthMode = 'auto' | 'sso' | 'secret' | 'env';

export interface DGrepQueryInput {
    startTimeUtc: string;
    endTimeUtc: string;
    query: string;
    queryType?: string;
    maxRows?: number;
    namespaceRegex?: string;
    nameRegex?: string;
}

export interface DGrepQueryResult {
    success: boolean;
    queryId?: string;
    queryStatus?: unknown;
    rowSet?: unknown;
    error?: {
        message: string;
        type?: string;
    };
    stderr?: string;
}

export interface DGrepRuntimeConfig {
    endpoint: string;
    mdsEndpoint: string;
    namespaceRegex: string;
    tenantId?: string;
}

export function getDGrepConfig(): DGrepRuntimeConfig {
    const config = vscode.workspace.getConfiguration('micy');
    const endpoint = config.get<string>('dgrep.endpoint', '')?.trim();
    const mdsEndpoint = config.get<string>('dgrep.mdsEndpoint', '')?.trim();
    const namespaceRegex = config.get<string>('dgrep.namespaceRegex', '')?.trim();
    const tenantId = config.get<string>('dgrep.tenantId', '')?.trim();

    if (!endpoint) {
        throw new Error('Missing configuration: micy.dgrep.endpoint');
    }
    if (!mdsEndpoint) {
        throw new Error('Missing configuration: micy.dgrep.mdsEndpoint');
    }
    if (!namespaceRegex) {
        throw new Error('Missing configuration: micy.dgrep.namespaceRegex');
    }

    return {
        endpoint,
        mdsEndpoint,
        namespaceRegex,
        tenantId: tenantId || undefined
    };
}

export async function hasDGrepAccessToken(): Promise<boolean> {
    try {
        const token = await tryResolveDGrepAccessTokenNonInteractive();
        return !!token?.trim();
    } catch {
        return false;
    }
}

function getDGrepAuthConfig(): { authMode: DGrepAuthMode; ssoScopes: string[] } {
    const config = vscode.workspace.getConfiguration('micy');
    const authModeRaw = (config.get<string>('dgrep.authMode', 'auto') || 'auto').trim().toLowerCase();
    const authMode: DGrepAuthMode = (authModeRaw === 'sso' || authModeRaw === 'secret' || authModeRaw === 'env' || authModeRaw === 'auto')
        ? authModeRaw
        : 'auto';
    const ssoScopes = (config.get<string[]>('dgrep.ssoScopes', []) || []).map(s => s.trim()).filter(Boolean);
    return { authMode, ssoScopes };
}

export function getDGrepAuthSettings(): { authMode: DGrepAuthMode; ssoScopes: string[] } {
    return getDGrepAuthConfig();
}

async function tryGetTokenFromSecretStorage(): Promise<string | undefined> {
    const secret = (await getSecret(DGREP_TOKEN_SECRET_KEY))?.trim();
    return secret || undefined;
}

function tryGetTokenFromEnv(): string | undefined {
    const env = process.env.MICY_DGREP_ACCESS_TOKEN?.trim();
    return env || undefined;
}

async function tryGetTokenFromSso(createIfNone: boolean): Promise<string | undefined> {
    const { ssoScopes } = getDGrepAuthConfig();

    let effectiveScopes = ssoScopes;
    if (!effectiveScopes.length) {
        // Silent scopes discovery: best-effort probe of the DGrep endpoints.
        // Some deployments challenge on the DGrep endpoint, others on the MDS endpoint.
        try {
            const cfg = getDGrepConfig();
            const cts = new vscode.CancellationTokenSource();
            try {
                const candidatePaths = ['', '/', '/api', '/api/query', '/query', '/v1/query', '/v2/query'];

                const buildProbeUrls = (baseUrl: string): string[] => {
                    try {
                        const u = new URL(baseUrl);
                        // Normalize by removing any trailing slash in the base pathname
                        const origin = u.origin;
                        const basePath = u.pathname.replace(/\/+$/, '');

                        const urls = candidatePaths.map(p => {
                            const suffix = p === '' ? '' : p;
                            const path = `${basePath}${suffix}`.replace(/\/+$/, '') || '/';
                            return `${origin}${path}`;
                        });
                        // Also probe the exact baseUrl as-is (in case it includes a required path)
                        urls.unshift(baseUrl);
                        return Array.from(new Set(urls));
                    } catch {
                        return [baseUrl];
                    }
                };

                const endpointsToProbe = [cfg.endpoint, cfg.mdsEndpoint]
                    .map(s => s.trim())
                    .filter(Boolean)
                    .flatMap(buildProbeUrls);

                for (const ep of endpointsToProbe) {
                    const info = await probeDGrepAuthChallenge(ep, cts.token);
                    const suggested = (info.suggestedScopes ?? []).map(s => s.trim()).filter(Boolean);
                    if (suggested.length) {
                        effectiveScopes = suggested;
                        break;
                    }
                }
            } finally {
                cts.dispose();
            }
        } catch {
            // Ignore and fall back to undefined.
        }
    }

    if (!effectiveScopes.length) {
        return undefined;
    }

    const session = await vscode.authentication.getSession('microsoft', effectiveScopes, { createIfNone });
    const token = session?.accessToken?.trim();
    return token || undefined;
}

async function tryResolveDGrepAccessTokenNonInteractive(): Promise<string | undefined> {
    const { authMode } = getDGrepAuthConfig();

    if (authMode === 'secret') {
        return await tryGetTokenFromSecretStorage();
    }
    if (authMode === 'env') {
        return tryGetTokenFromEnv();
    }
    if (authMode === 'sso') {
        return await tryGetTokenFromSso(false);
    }

    // auto: secret -> env -> sso (non-interactive)
    return (await tryGetTokenFromSecretStorage())
        ?? tryGetTokenFromEnv()
        ?? (await tryGetTokenFromSso(false));
}

async function resolveDGrepAccessTokenInteractive(): Promise<string> {
    const { authMode, ssoScopes } = getDGrepAuthConfig();

    if (authMode === 'secret') {
        const t = await tryGetTokenFromSecretStorage();
        if (t) return t;
        throw new Error('DGrep token not found in SecretStorage. Run `micy.setupDGrep` or switch auth mode.');
    }

    if (authMode === 'env') {
        const t = tryGetTokenFromEnv();
        if (t) return t;
        throw new Error('Missing env var `MICY_DGREP_ACCESS_TOKEN` (DGrep auth mode is env).');
    }

    if (authMode === 'sso') {
        const t = await tryGetTokenFromSso(true);
        if (t) return t;
        if (!ssoScopes.length) {
            throw new Error('Failed to acquire DGrep token via Microsoft SSO and scopes could not be auto-detected from the DGrep endpoint. If needed, set `micy.dgrep.ssoScopes` or run `micy.setupDGrep` and choose "Detect Now".');
        }
        throw new Error('Failed to acquire DGrep token via Microsoft SSO.');
    }

    // auto: secret -> env -> sso (interactive as last resort)
    const secret = await tryGetTokenFromSecretStorage();
    if (secret) return secret;
    const env = tryGetTokenFromEnv();
    if (env) return env;

    const sso = await tryGetTokenFromSso(true);
    if (sso) return sso;

    if (!ssoScopes.length) {
        throw new Error('Missing DGrep access token. Microsoft SSO is enabled but scopes are not configured and could not be auto-detected. Set `micy.dgrep.ssoScopes`, or store a token in SecretStorage, or set env var `MICY_DGREP_ACCESS_TOKEN`.');
    }

    throw new Error('Missing DGrep access token. Configure SSO via `micy.setupDGrep`, store a token in SecretStorage, or set env var `MICY_DGREP_ACCESS_TOKEN`.');
}

function getHelperCsprojPath(): string {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
        throw new Error('No workspace folder open');
    }

    return path.join(workspaceRoot, 'dgrep-helper', 'Micy.DGrepHelper', 'Micy.DGrepHelper.csproj');
}

export async function runDGrepQueryRowSet(input: DGrepQueryInput, token: vscode.CancellationToken): Promise<DGrepQueryResult> {
    const cfg = getDGrepConfig();
    const csproj = getHelperCsprojPath();
    const accessToken = await resolveDGrepAccessTokenInteractive();

    const maxRows = typeof input.maxRows === 'number' && input.maxRows > 0 ? input.maxRows : 2000;

    const effectiveNamespaceRegex = (input.namespaceRegex?.trim() || cfg.namespaceRegex);
    const effectiveNameRegex = input.nameRegex?.trim();

    const args: string[] = [
        'run',
        '-c',
        'Release',
        '--project',
        csproj,
        '--',
        'query-rowset',
        '--endpoint',
        cfg.endpoint,
        '--mds',
        cfg.mdsEndpoint,
        '--namespace',
        effectiveNamespaceRegex,
        '--start',
        input.startTimeUtc,
        '--end',
        input.endTimeUtc,
        '--query',
        input.query,
        '--maxRows',
        String(maxRows)
    ];

    if (effectiveNameRegex) {
        args.push('--nameRegex', effectiveNameRegex);
    }

    if (cfg.tenantId) {
        args.push('--tenant', cfg.tenantId);
    }

    if (input.queryType) {
        args.push('--queryType', input.queryType);
    }

    const env = {
        ...process.env,
        MICY_DGREP_ACCESS_TOKEN: accessToken
    };

    const result = await new Promise<{ stdout: string; stderr: string; exitCode: number }>((resolve) => {
        const child = cp.execFile('dotnet', args, {
            env,
            windowsHide: true,
            timeout: 5 * 60_000,
            maxBuffer: 10 * 1024 * 1024
        }, (error, stdout, stderr) => {
            resolve({
                stdout: stdout ?? '',
                stderr: stderr ?? '',
                exitCode: error ? (typeof (error as any).code === 'number' ? (error as any).code : 1) : 0
            });
        });

        token.onCancellationRequested(() => {
            child.kill();
            resolve({ stdout: '', stderr: 'Cancelled', exitCode: 1 });
        });
    });

    const stdout = result.stdout.trim();
    if (!stdout) {
        return {
            success: false,
            error: { message: 'DGrep helper returned empty output' },
            stderr: result.stderr
        };
    }

    try {
        const parsed = JSON.parse(stdout) as DGrepQueryResult;
        if (result.stderr) {
            parsed.stderr = result.stderr;
        }
        return parsed;
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return {
            success: false,
            error: { message: `Failed to parse DGrep helper JSON: ${message}` },
            stderr: result.stderr || stdout
        };
    }
}
