import * as vscode from 'vscode';
import { storeSecret, deleteSecret } from '../services/secretStorage';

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
                    // eslint-disable-next-line no-new
                    new RegExp(v);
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

        const tokenChoice = await vscode.window.showQuickPick(
            [
                { label: 'Store access token securely (recommended)', value: 'store' },
                { label: 'Keep using env var MICY_DGREP_ACCESS_TOKEN', value: 'env' },
                { label: 'Clear stored token', value: 'clear' }
            ],
            { title: 'DGrep access token', ignoreFocusOut: true }
        );
        if (!tokenChoice) return false;

        await config.update('dgrep.endpoint', endpoint.trim(), targetPick.target);
        await config.update('dgrep.mdsEndpoint', mdsEndpoint.trim(), targetPick.target);
        await config.update('dgrep.namespaceRegex', namespaceRegex.trim(), targetPick.target);
        await config.update('dgrep.tenantId', tenantId.trim(), targetPick.target);

        if (tokenChoice.value === 'store') {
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
        } else if (tokenChoice.value === 'clear') {
            await deleteSecret(DGREP_TOKEN_SECRET_KEY);
        }

        vscode.window.showInformationMessage('DGrep configuration saved. You can now use /logs.');
        return true;
    }
}
