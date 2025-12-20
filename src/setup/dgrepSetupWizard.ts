import * as vscode from 'vscode';
import { storeSecret, deleteSecret } from '../services/secretStorage';
import { probeDGrepAuthChallenge } from '../services/dgrepAuthProbe';

const DGREP_TOKEN_SECRET_KEY = 'micy.dgrep.accessToken';

type ConfigTargetChoice = {
    label: string;
    target: vscode.ConfigurationTarget;
};

export class DGrepSetupWizard {
    static async run(contextTitle: string = 'DGrep Setup'): Promise<boolean> {
        const config = vscode.workspace.getConfiguration('micy');

        const proceed = await vscode.window.showInformationMessage(
            `${contextTitle}: configure DGrep endpoint, MDS endpoint, namespace filter, and (optionally) an access token.`,
            { modal: false },
            'Start',
            'Cancel'
        );
        if (proceed !== 'Start') return false;

        const targetPick = await vscode.window.showQuickPick<ConfigTargetChoice>(
            [
                { label: 'User Settings (recommended)', target: vscode.ConfigurationTarget.Global },
                { label: 'Workspace Settings', target: vscode.ConfigurationTarget.Workspace }
            ],
            {
                title: 'Where should DGrep settings be saved?',
                ignoreFocusOut: true
            }
        );
        if (!targetPick) return false;

        const currentEndpoint = config.get<string>('dgrep.endpoint', '');
        const endpoint = await vscode.window.showInputBox({
            title: 'DGrep endpoint',
            prompt: 'Enter the DGrep server endpoint URL',
            placeHolder: 'https://<dgrep-endpoint>/',
            value: currentEndpoint,
            ignoreFocusOut: true,
            validateInput: (v) => {
                if (!v?.trim()) return 'Endpoint is required';
                if (!/^https:\/\//i.test(v.trim())) return 'Endpoint must start with https://';
                return null;
            }
        });
        if (endpoint === undefined) return false;

        const currentMds = config.get<string>('dgrep.mdsEndpoint', '');
        const mdsEndpoint = await vscode.window.showInputBox({
            title: 'MDS endpoint',
            prompt: 'Enter the MDS endpoint URL required by DGrep',
            placeHolder: 'https://<mds-endpoint>/',
            value: currentMds,
            ignoreFocusOut: true,
            validateInput: (v) => {
                if (!v?.trim()) return 'MDS endpoint is required';
                if (!/^https:\/\//i.test(v.trim())) return 'MDS endpoint must start with https://';
                return null;
            }
        });
        if (mdsEndpoint === undefined) return false;

        const currentNs = config.get<string>('dgrep.namespaceRegex', '');
        const namespaceRegex = await vscode.window.showInputBox({
            title: 'NamespaceRegex',
            prompt: 'Regex for namespaces you want DGrep to search (required)',
            placeHolder: '.*',
            value: currentNs,
            ignoreFocusOut: true,
            validateInput: (v) => {
                if (!v?.trim()) return 'NamespaceRegex is required';
                try {
                    // Basic regex validation
                    RegExp(v);
                    return null;
                } catch {
                    return 'Invalid regex';
                }
            }
        });
        if (namespaceRegex === undefined) return false;

        const currentTenantId = config.get<string>('dgrep.tenantId', '');
        const tenantId = await vscode.window.showInputBox({
            title: 'Tenant ID (optional)',
            prompt: 'Optional tenant ID, if your DGrep environment requires it',
            placeHolder: 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
            value: currentTenantId,
            ignoreFocusOut: true,
            validateInput: (v) => {
                if (!v?.trim()) return null;
                if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v.trim())) {
                    return 'Tenant ID must be a GUID (or leave empty)';
                }
                return null;
            }
        });
        if (tenantId === undefined) return false;

        const authMode = await vscode.window.showQuickPick(
            [
                { label: 'Microsoft SSO (recommended)', value: 'sso', detail: 'Use your signed-in Microsoft account to get a DGrep token' },
                { label: 'Store token in VS Code SecretStorage', value: 'secret', detail: 'Paste a token once; stored securely' },
                { label: 'Use environment variable', value: 'env', detail: 'Read token from MICY_DGREP_ACCESS_TOKEN' },
                { label: 'Auto (try SecretStorage, env, then SSO)', value: 'auto', detail: 'Best-effort fallback order' }
            ],
            { title: 'DGrep authentication', ignoreFocusOut: true }
        );
        if (!authMode) return false;

        await config.update('dgrep.endpoint', endpoint.trim(), targetPick.target);
        await config.update('dgrep.mdsEndpoint', mdsEndpoint.trim(), targetPick.target);
        await config.update('dgrep.namespaceRegex', namespaceRegex.trim(), targetPick.target);
        await config.update('dgrep.tenantId', tenantId.trim(), targetPick.target);

        await config.update('dgrep.authMode', authMode.value, targetPick.target);

        if (authMode.value === 'sso' || authMode.value === 'auto') {
            const currentScopes = config.get<string[]>('dgrep.ssoScopes', []) || [];

            const probe = await vscode.window.showInformationMessage(
                'Optional: try to detect DGrep AAD resource/scope from the endpoint (best-effort).',
                { modal: false },
                'Detect Now',
                'Skip'
            );

            let suggestedScopes: string[] = [];
            if (probe === 'Detect Now') {
                const info = await vscode.window.withProgress({
                    location: vscode.ProgressLocation.Notification,
                    title: 'Probing DGrep endpoint authentication challenge...',
                    cancellable: true
                }, async (_progress, cancellationToken) => {
                    return await probeDGrepAuthChallenge(endpoint.trim(), cancellationToken);
                });

                if (info.wwwAuthenticate) {
                    const details: string[] = [];
                    details.push(`Status: ${info.status ?? 'unknown'}`);
                    if (info.authorizationUri) details.push(`authorization_uri: ${info.authorizationUri}`);
                    if (info.resourceId) details.push(`resource_id: ${info.resourceId}`);
                    if (info.suggestedScopes?.length) details.push(`suggestedScopes: ${info.suggestedScopes.join(' ')}`);

                    suggestedScopes = info.suggestedScopes ?? [];
                    vscode.window.showInformationMessage(
                        `DGrep auth challenge detected. ${details.join(' | ')}`
                    );
                } else {
                    vscode.window.showWarningMessage(
                        'Could not detect a WWW-Authenticate challenge from the DGrep endpoint. You may need to get scopes from your monitoring/SRE team.'
                    );
                }
            }

            const scopesRaw = await vscode.window.showInputBox({
                title: 'DGrep SSO scope(s)',
                prompt: 'Enter DGrep AAD scope(s) (space or comma separated). This is environment-specific (ask your monitoring/SRE team).',
                placeHolder: 'api://<app-id>/.default',
                value: (currentScopes.length ? currentScopes : suggestedScopes).join(' '),
                ignoreFocusOut: true
            });
            if (scopesRaw === undefined) return false;

            const scopes = scopesRaw
                .split(/[\s,]+/g)
                .map(s => s.trim())
                .filter(Boolean);

            await config.update('dgrep.ssoScopes', scopes, targetPick.target);

            if (authMode.value === 'sso' && scopes.length) {
                const trySignIn = await vscode.window.showInformationMessage(
                    'Try Microsoft SSO sign-in now to validate scopes?',
                    { modal: false },
                    'Sign in',
                    'Skip'
                );
                if (trySignIn === 'Sign in') {
                    try {
                        await vscode.authentication.getSession('microsoft', scopes, { createIfNone: true });
                        vscode.window.showInformationMessage('Microsoft SSO token acquired successfully.');
                    } catch (e) {
                        const msg = e instanceof Error ? e.message : String(e);
                        vscode.window.showWarningMessage(`Could not acquire token via SSO yet: ${msg}`);
                    }
                }
            }
        }

        if (authMode.value === 'secret') {
            const accessToken = await vscode.window.showInputBox({
                title: 'DGrep access token',
                prompt: 'Paste a DGrep access token. It will be stored in VS Code SecretStorage.',
                password: true,
                ignoreFocusOut: true,
                validateInput: (v) => {
                    if (!v?.trim()) return 'Token is required';
                    return null;
                }
            });
            if (accessToken === undefined) return false;
            await storeSecret(DGREP_TOKEN_SECRET_KEY, accessToken.trim());
        } else if (authMode.value === 'env') {
            // nothing to store
        }

        // If user switched away from SecretStorage, don't force-delete, but offer to clear.
        if (authMode.value !== 'secret') {
            const clear = await vscode.window.showQuickPick(
                [
                    { label: 'Keep any stored token', value: 'keep' },
                    { label: 'Clear stored token', value: 'clear' }
                ],
                { title: 'SecretStorage token', ignoreFocusOut: true }
            );
            if (clear?.value === 'clear') {
                await deleteSecret(DGREP_TOKEN_SECRET_KEY);
            }
        }

        vscode.window.showInformationMessage('DGrep configuration saved. You can now use /logs.');
        return true;
    }
}
