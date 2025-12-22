import * as vscode from 'vscode';
import { deleteSecret, storeSecret } from '../services/secretStorage';

const ECS_AUTH_SECRET_KEY = 'micy.ecs.authHeaderValue';

type EcsAuthMode = 'auto' | 'none' | 'secret' | 'env' | 'sso';

type ConfigTargetChoice = {
    label: string;
    target: vscode.ConfigurationTarget;
};

export class EcsSetupWizard {
    static async run(contextTitle: string = 'ECS Setup'): Promise<boolean> {
        const config = vscode.workspace.getConfiguration('micy');

        const proceed = await vscode.window.showInformationMessage(
            `${contextTitle}: configure ECS domain, agents, and (optionally) an authorization header value.`,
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
                title: 'Where should ECS settings be saved?',
                ignoreFocusOut: true
            }
        );
        if (!targetPick) return false;

        const currentDomain = config.get<string>('ecs.domain', '');
        const domainPick = await vscode.window.showQuickPick(
            [
                { label: 'M365 client apps (recommended)', value: 'https://ecs.office.com', detail: 'EcsDomain.Prod_M365ClientApps' },
                { label: 'Teams client apps', value: 'https://config.teams.microsoft.com', detail: 'EcsDomain.Prod_TeamsClientApps' },
                { label: 'Consumer client apps', value: 'https://config.edge.skype.com', detail: 'EcsDomain.Prod_ConsumerClientApps' },
                { label: 'Internal services (S2S)', value: 'https://s2s.config.skype.com', detail: 'EcsDomain.Prod_InternalServices' },
                { label: 'Custom URL...', value: '__custom__', detail: 'Enter a domain URL manually' }
            ],
            {
                title: 'ECS domain',
                placeHolder: currentDomain ? `Current: ${currentDomain}` : 'Choose the ECS domain your service uses',
                ignoreFocusOut: true
            }
        );
        if (!domainPick) return false;

        let domain: string;
        if (domainPick.value === '__custom__') {
            const entered = await vscode.window.showInputBox({
                title: 'ECS domain (custom)',
                prompt: 'Enter the ECS domain URL (must start with https://)',
                placeHolder: 'https://ecs.office.com',
                value: currentDomain,
                ignoreFocusOut: true,
                validateInput: (v) => {
                    if (!v?.trim()) return 'Domain is required';
                    if (!/^https:\/\//i.test(v.trim())) return 'Domain must start with https://';
                    return null;
                }
            });
            if (entered === undefined) return false;
            domain = entered.trim();
        } else {
            domain = domainPick.value;
        }

        const currentClient = config.get<string>('ecs.client', 'micy-vscode');
        const client = await vscode.window.showInputBox({
            title: 'ECS client name',
            prompt: 'Client name sent to ECS for identification',
            placeHolder: 'micy-vscode',
            value: currentClient,
            ignoreFocusOut: true,
            validateInput: (v) => {
                if (!v?.trim()) return 'Client name is required';
                return null;
            }
        });
        if (client === undefined) return false;

        const currentAgents = (config.get<string[]>('ecs.agents', []) || []).join(' ');
        const agentsRaw = await vscode.window.showInputBox({
            title: 'ECS agents',
            prompt: 'Enter ECS agent names (space or comma separated)',
            placeHolder: 'agentA agentB',
            value: currentAgents,
            ignoreFocusOut: true,
            validateInput: (v) => {
                if (!v?.trim()) return 'At least one agent is required';
                return null;
            }
        });
        if (agentsRaw === undefined) return false;

        const agents = agentsRaw
            .split(/[\s,]+/g)
            .map(s => s.trim())
            .filter(Boolean);

        const authModePick = await vscode.window.showQuickPick(
            [
                { label: 'None', value: 'none' as const, detail: 'Do not send Authorization header' },
                { label: 'Microsoft SSO (user sign-in)', value: 'sso' as const, detail: 'Acquire token via VS Code sign-in using `micy.ecs.ssoScopes`' },
                { label: 'Store header value in VS Code SecretStorage', value: 'secret' as const, detail: 'Paste once; stored securely' },
                { label: 'Use environment variable', value: 'env' as const, detail: 'Read from MICY_ECS_ACCESS_TOKEN' },
                { label: 'Auto (try SecretStorage, then env)', value: 'auto' as const, detail: 'Best-effort fallback order' }
            ],
            { title: 'ECS authentication', ignoreFocusOut: true }
        );
        if (!authModePick) return false;

        const authMode: EcsAuthMode = authModePick.value;

        await config.update('ecs.domain', domain.trim(), targetPick.target);
        await config.update('ecs.client', client.trim(), targetPick.target);
        await config.update('ecs.agents', agents, targetPick.target);
        await config.update('ecs.authMode', authMode, targetPick.target);

        if (authMode === 'sso') {
            // Intentionally do not prompt for scopes.
            // In SSO mode, the first /ecs fetch will attempt to auto-discover required scopes from the AAD redirect.
            vscode.window.showInformationMessage('ECS SSO enabled. On first /ecs fetch, Micy will sign you in via Microsoft SSO and attempt to auto-detect required scopes from the AAD redirect.');
        }

        if (authMode === 'secret') {
            const authHeaderValue = await vscode.window.showInputBox({
                title: 'Authorization header value',
                prompt: 'Paste the full Authorization header value (e.g. "Bearer <token>"). It will be stored in VS Code SecretStorage.',
                password: true,
                ignoreFocusOut: true,
                validateInput: (v) => {
                    if (!v?.trim()) return 'Authorization header value is required';
                    return null;
                }
            });
            if (authHeaderValue === undefined) return false;
            await storeSecret(ECS_AUTH_SECRET_KEY, authHeaderValue.trim());
        } else {
            const clear = await vscode.window.showQuickPick(
                [
                    { label: 'Keep any stored header value', value: 'keep' },
                    { label: 'Clear stored header value', value: 'clear' }
                ],
                { title: 'SecretStorage header value', ignoreFocusOut: true }
            );
            if (clear?.value === 'clear') {
                await deleteSecret(ECS_AUTH_SECRET_KEY);
            }
        }

        vscode.window.showInformationMessage('ECS configuration saved. You can now use /ecs fetch.');
        return true;
    }
}
