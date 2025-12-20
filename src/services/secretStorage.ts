import * as vscode from 'vscode';

let secretStorage: vscode.SecretStorage | undefined;

export function setSecretStorage(storage: vscode.SecretStorage): void {
    secretStorage = storage;
}

export function hasSecretStorage(): boolean {
    return !!secretStorage;
}

export async function getSecret(key: string): Promise<string | undefined> {
    if (!secretStorage) return undefined;
    const value = await secretStorage.get(key);
    return value ?? undefined;
}

export async function storeSecret(key: string, value: string): Promise<void> {
    if (!secretStorage) {
        throw new Error('SecretStorage not initialized');
    }
    await secretStorage.store(key, value);
}

export async function deleteSecret(key: string): Promise<void> {
    if (!secretStorage) return;
    await secretStorage.delete(key);
}
