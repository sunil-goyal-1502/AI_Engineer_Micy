import * as vscode from 'vscode';
import { getSecret } from './secretStorage';

import type {
    IEcsConfiguration,
    IEcsData,
    IEcsParameters,
    ILogger,
    ILoggerFactory
} from '@1js/ecs-client';

import { createInstance, type IEndpointsManager, type IEndpointsManagerContext } from '@1js/endpoints-manager';

export interface EcsSettings {
    domain: string;
    client: string;
    agents: string[];
}

export interface EcsLastFetchSnapshot {
    fetchedAtIso: string;
    domain: string;
    client: string;
    agents: string[];
    etag?: string;
    configuration: IEcsConfiguration;
}

type EcsAuthMode = 'auto' | 'none' | 'secret' | 'env' | 'sso';

const ECS_AUTH_SECRET_KEY = 'micy.ecs.authHeaderValue';
const ECS_AUTH_ENV_VAR = 'MICY_ECS_ACCESS_TOKEN';

export class EcsService {
    private readonly endpointsManager: IEndpointsManager<unknown>;
    private readonly loggerFactory: ILoggerFactory;
    private ecsModule: (typeof import('@1js/ecs-client')) | null = null;
    private lastFetchSnapshot: EcsLastFetchSnapshot | null = null;

    constructor(private readonly context: vscode.ExtensionContext) {
        this.loggerFactory = this.createLoggerFactory();
        this.endpointsManager = this.createEndpointsManager();
    }

    private createLoggerFactory(): ILoggerFactory {
        return {
            newLogger: (label: string, loggerName: 'services-io-ecs'): ILogger => {
                const prefix = `[${loggerName}] ${label}`;
                return {
                    error: (message: string, ...args: unknown[]) => console.error(prefix, message, ...args),
                    warn: (message: string, ...args: unknown[]) => console.warn(prefix, message, ...args),
                    debug: (message: string, ...args: unknown[]) => console.debug(prefix, message, ...args),
                    log: (message: string, ...args: unknown[]) => console.log(prefix, message, ...args)
                };
            }
        };
    }

    private createEndpointsManager(): IEndpointsManager<unknown> {
        const managerContext: IEndpointsManagerContext = {
            globalContext: {
                setTimeout: (callback: () => void, timeInMs: number) => setTimeout(callback, timeInMs) as unknown as number,
                clearTimeout: (timeOutKey: number) => clearTimeout(timeOutKey as unknown as NodeJS.Timeout)
            },
            telemetryProvider: () => {
                // Intentionally no-op. ECS SDK expects a telemetry provider, but we don't emit telemetry from the extension.
            },
            configuration: {
                modelInitializationTimeoutInMs: 10_000,
                baseUrlResolutionTimeoutInMs: 10_000,
                defaultRequestTimeoutInMs: 30_000
            }
        };

        return createInstance({}, managerContext);
    }

    private getExtensionVersion(): string {
        const extensionId = 'sungoyal.ai-engineer-micy';
        const ext = vscode.extensions.getExtension(extensionId);
        return String(ext?.packageJSON?.version ?? '0.0.0');
    }

    private readSettings(): EcsSettings {
        const cfg = vscode.workspace.getConfiguration('micy');
        const domain = String(cfg.get('ecs.domain', '')).trim();
        const client = String(cfg.get('ecs.client', 'micy-vscode')).trim();
        const agentsValue = cfg.get<unknown>('ecs.agents', []);
        const agents = Array.isArray(agentsValue)
            ? agentsValue.map(v => String(v).trim()).filter(Boolean)
            : [];
        return { domain, client, agents };
    }

    private readAuthMode(): EcsAuthMode {
        const cfg = vscode.workspace.getConfiguration('micy');
        const raw = String(cfg.get('ecs.authMode', 'auto') ?? 'auto').trim().toLowerCase();
        if (raw === 'none' || raw === 'secret' || raw === 'env' || raw === 'auto' || raw === 'sso') {
            return raw;
        }
        return 'auto';
    }

    private readSsoScopes(): string[] {
        const cfg = vscode.workspace.getConfiguration('micy');
        return (cfg.get<string[]>('ecs.ssoScopes', []) || []).map(s => s.trim()).filter(Boolean);
    }

    private looksLikeAadHtmlRedirect(errorMessage: string | undefined): boolean {
        const msg = (errorMessage || '').trim();
        if (!msg) return false;
        return (
            /login\.microsoftonline\.com\/.+\/oauth2\/v2\.0\/authorize/i.test(msg) ||
            /content-type\s*:?\s*text\/html/i.test(msg) ||
            /Unexpected token\s*['"]?<['"]?/i.test(msg) ||
            /<!doctype\s+html|<html/i.test(msg)
        );
    }

    private extractAadScopesFromAuthorizeUrl(errorMessage: string | undefined): string[] | undefined {
        const msg = (errorMessage || '').trim();
        if (!msg) return undefined;

        const match = msg.match(/https?:\/\/login\.microsoftonline\.com\/[^\s"']+/i);
        if (!match?.[0]) return undefined;
        try {
            const u = new URL(match[0]);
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

    private async tryGetAuthHeaderFromSecretStorage(): Promise<string | undefined> {
        const v = (await getSecret(ECS_AUTH_SECRET_KEY))?.trim();
        return v || undefined;
    }

    private tryGetAuthHeaderFromEnv(): string | undefined {
        const v = process.env[ECS_AUTH_ENV_VAR]?.trim();
        return v || undefined;
    }

    private async resolveAuthHeaderValue(): Promise<string | undefined> {
        const mode = this.readAuthMode();

        if (mode === 'none') {
            return undefined;
        }
        if (mode === 'secret') {
            const v = await this.tryGetAuthHeaderFromSecretStorage();
            if (!v) {
                throw new Error('ECS authMode is secret but no SecretStorage value is set. Run `micy.setupEcs` or switch auth mode.');
            }
            return v;
        }
        if (mode === 'env') {
            const v = this.tryGetAuthHeaderFromEnv();
            if (!v) {
                throw new Error(`ECS authMode is env but ${ECS_AUTH_ENV_VAR} is not set.`);
            }
            return v;
        }

        if (mode === 'sso') {
            const scopes = this.readSsoScopes();
            // If scopes are not configured, we will attempt to auto-discover them from the AAD redirect
            // on the first unauthenticated fetch.
            if (!scopes.length) {
                return undefined;
            }

            const session = await vscode.authentication.getSession('microsoft', scopes, { createIfNone: true });
            const token = session?.accessToken?.trim();
            return token ? `Bearer ${token}` : undefined;
        }

        // auto: secret -> env -> sso (non-interactive)
        const secret = await this.tryGetAuthHeaderFromSecretStorage();
        if (secret) return secret;
        const env = this.tryGetAuthHeaderFromEnv();
        if (env) return env;

        const scopes = this.readSsoScopes();
        if (!scopes.length) {
            return undefined;
        }
        const session = await vscode.authentication.getSession('microsoft', scopes, { createIfNone: false });
        const token = session?.accessToken?.trim();
        return token ? `Bearer ${token}` : undefined;
    }

    private async fetchOnce(
        ecs: typeof import('@1js/ecs-client'),
        settings: EcsSettings,
        version: string,
        domain: string,
        authHeaderValue: string | undefined
    ): Promise<IEcsData<IEcsConfiguration>> {
        const ecsParameters: IEcsParameters = {
            client: settings.client,
            version,
            domain,
            agents: settings.agents.length ? settings.agents : undefined,
            additionalHeaders: authHeaderValue ? { Authorization: authHeaderValue } : undefined
        };

        const ecsClient = ecs.createEcsClient<IEcsConfiguration>({
            serviceName: 'Micy/Ecs',
            ecsParameters,
            endpointsManager: this.endpointsManager,
            loggerFactory: this.loggerFactory
        });

        return await ecsClient.fetch();
    }

    private normalizeDomain(domain: string): string {
        // Allow either a full URL or a known enum key.
        const trimmed = domain.trim();
        if (!trimmed) {
            return trimmed;
        }

        return trimmed;
    }

    private async getEcsModule(): Promise<typeof import('@1js/ecs-client')> {
        if (!this.ecsModule) {
            // @1js/ecs-client is ESM. Use dynamic import to avoid ERR_REQUIRE_ESM
            // and to prevent extension activation from failing.
            this.ecsModule = await import('@1js/ecs-client');
        }
        return this.ecsModule;
    }

    async fetchConfiguration(): Promise<IEcsData<IEcsConfiguration>> {
        const settings = this.readSettings();
        const version = this.getExtensionVersion();
        const mode = this.readAuthMode();

        if (!settings.domain) {
            throw new Error('Missing configuration: micy.ecs.domain. Run `micy.setupEcs` to configure ECS.');
        }

        if (!settings.agents.length) {
            const cfg = vscode.workspace.getConfiguration('micy');
            const inspected = cfg.inspect<unknown>('ecs.agents');
            const globalAgents = Array.isArray(inspected?.globalValue)
                ? (inspected?.globalValue as unknown[]).map(v => String(v).trim()).filter(Boolean)
                : [];
            const workspaceAgents = Array.isArray(inspected?.workspaceValue)
                ? (inspected?.workspaceValue as unknown[]).map(v => String(v).trim()).filter(Boolean)
                : [];

            if (globalAgents.length && !workspaceAgents.length && inspected?.workspaceValue !== undefined) {
                throw new Error(
                    'Missing configuration: micy.ecs.agents (effective value is empty). It looks like Workspace settings are overriding your User setting. ' +
                    'Remove/adjust the workspace-level "micy.ecs.agents" or rerun `micy.setupEcs` and save to Workspace.'
                );
            }

            throw new Error('Missing configuration: micy.ecs.agents. Run `micy.setupEcs` to configure ECS agents.');
        }

        const ecs = await this.getEcsModule();

        const normalizedDomain = (() => {
            const d = this.normalizeDomain(settings.domain);
            // Support enum key mapping when user provides something like "Prod_M365ClientApps".
            const asEnumKey = (ecs.EcsDomain as unknown as Record<string, string>)[d];
            return asEnumKey || d;
        })();

        let authHeaderValue = await this.resolveAuthHeaderValue();
        let result = await this.fetchOnce(ecs, settings, version, normalizedDomain, authHeaderValue);

        // Transparent Microsoft SSO flow:
        // If user enabled SSO but scopes weren't configured, attempt to auto-detect scopes from AAD redirect
        // and retry with a freshly acquired token.
        if (mode === 'sso' && !authHeaderValue && this.looksLikeAadHtmlRedirect(result.errorMessage)) {
            const discoveredScopes = this.extractAadScopesFromAuthorizeUrl(result.errorMessage);
            if (!discoveredScopes?.length) {
                throw new Error(
                    'ECS requires AAD auth but the required scopes could not be auto-detected from the redirect response. ' +
                    'Ask your service owner for the ECS AAD scope(s) and set `micy.ecs.ssoScopes` (then retry /ecs fetch).'
                );
            }

            const session = await vscode.authentication.getSession('microsoft', discoveredScopes, { createIfNone: true });
            const token = session?.accessToken?.trim();
            if (!token) {
                throw new Error('Failed to acquire ECS token via Microsoft SSO.');
            }

            authHeaderValue = `Bearer ${token}`;
            result = await this.fetchOnce(ecs, settings, version, normalizedDomain, authHeaderValue);
        }

        if (Number(result.requestStatus) === 0 && result.ecsConfiguration) {
            this.lastFetchSnapshot = {
                fetchedAtIso: new Date().toISOString(),
                domain: normalizedDomain,
                client: settings.client,
                agents: [...settings.agents],
                etag: result.headers?.ETag,
                configuration: result.ecsConfiguration
            };
        }

        return result;
    }

    getLastFetchSnapshot(): EcsLastFetchSnapshot | null {
        return this.lastFetchSnapshot;
    }
}

let ecsServiceInstance: EcsService | null = null;

export function createEcsService(context: vscode.ExtensionContext): EcsService {
    if (!ecsServiceInstance) {
        ecsServiceInstance = new EcsService(context);
    }
    return ecsServiceInstance;
}
