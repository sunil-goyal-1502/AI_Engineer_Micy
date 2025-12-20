import * as cp from 'child_process';
import * as path from 'path';
import * as vscode from 'vscode';
import { getSecret } from './secretStorage';

const DGREP_TOKEN_SECRET_KEY = 'micy.dgrep.accessToken';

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
        const token = await resolveDGrepAccessToken();
        return !!token?.trim();
    } catch {
        return false;
    }
}

async function resolveDGrepAccessToken(): Promise<string> {
    const secret = (await getSecret(DGREP_TOKEN_SECRET_KEY))?.trim();
    if (secret) return secret;

    const env = process.env.MICY_DGREP_ACCESS_TOKEN?.trim();
    if (env) return env;

    throw new Error('Missing DGrep access token. Run command `micy.setupDGrep` or set env var `MICY_DGREP_ACCESS_TOKEN`.');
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
    const accessToken = await resolveDGrepAccessToken();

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
