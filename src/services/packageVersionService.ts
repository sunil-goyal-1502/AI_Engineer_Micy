import * as vscode from 'vscode';
import { SetupWizard } from '../setup/setupWizard';

/**
 * Package type enum for different ecosystems
 */
export type PackageType = 'nuget' | 'npm' | 'pypi' | 'maven' | 'go' | 'gem' | 'cargo' | 'unknown';

/**
 * Package feed configuration
 */
export interface PackageFeed {
    name: string;
    url: string;
    type: PackageType;
    isAzureArtifacts: boolean;
}

/**
 * Version info result
 */
export interface VersionInfo {
    packageName: string;
    currentVersion?: string;
    latestVersion: string;
    allVersions?: string[];
    source: string; // Feed name or 'public'
    isInternal: boolean;
}

/**
 * Language-agnostic Package Version Service
 * Queries Azure Artifacts (internal) and public registries to find latest package versions
 */
export class PackageVersionService {
    private feeds: PackageFeed[] = [];
    private adoToken: string | null = null;

    constructor(private workspaceFolder: vscode.WorkspaceFolder) {}

    /**
     * Initialize the service - discover feeds and authenticate
     */
    async initialize(): Promise<boolean> {
        try {
            // Get ADO authentication for internal feeds
            const authHeader = await SetupWizard.getAuthHeader();
            if (authHeader) {
                // Extract token from "Bearer <token>" or "Basic <token>"
                const parts = authHeader.split(' ');
                if (parts.length === 2) {
                    this.adoToken = parts[1];
                }
            }

            // Discover feeds from config files
            await this.discoverFeeds();
            
            return true;
        } catch (error) {
            console.error('PackageVersionService initialization failed:', error);
            return false;
        }
    }

    /**
     * Discover package feeds from various config files
     */
    private async discoverFeeds(): Promise<void> {
        this.feeds = [];

        // NuGet feeds from nuget.config
        await this.discoverNuGetFeeds();
        
        // npm feeds from .npmrc
        await this.discoverNpmFeeds();
        
        // Python feeds from pip.conf or pyproject.toml
        await this.discoverPyPIFeeds();

        // Add default public feeds as fallbacks
        this.addDefaultPublicFeeds();
    }

    /**
     * Discover NuGet feeds from nuget.config
     */
    private async discoverNuGetFeeds(): Promise<void> {
        const configPatterns = ['**/nuget.config', '**/NuGet.config', '**/NuGet.Config'];
        
        for (const pattern of configPatterns) {
            try {
                const files = await vscode.workspace.findFiles(
                    new vscode.RelativePattern(this.workspaceFolder, pattern),
                    '**/node_modules/**',
                    5
                );

                for (const file of files) {
                    const content = (await vscode.workspace.fs.readFile(file)).toString();
                    
                    // Parse XML to find packageSources
                    const sourceMatches = content.matchAll(/<add\s+key="([^"]+)"\s+value="([^"]+)"/gi);
                    for (const match of sourceMatches) {
                        const name = match[1];
                        const url = match[2];
                        
                        if (url.includes('pkgs.dev.azure.com') || url.includes('pkgs.visualstudio.com')) {
                            this.feeds.push({
                                name,
                                url,
                                type: 'nuget',
                                isAzureArtifacts: true
                            });
                        } else if (url.includes('nuget.org') || url.includes('api.nuget.org')) {
                            this.feeds.push({
                                name,
                                url,
                                type: 'nuget',
                                isAzureArtifacts: false
                            });
                        }
                    }
                }
            } catch {
                // Ignore errors
            }
        }
    }

    /**
     * Discover npm feeds from .npmrc
     */
    private async discoverNpmFeeds(): Promise<void> {
        try {
            const files = await vscode.workspace.findFiles(
                new vscode.RelativePattern(this.workspaceFolder, '**/.npmrc'),
                '**/node_modules/**',
                5
            );

            for (const file of files) {
                const content = (await vscode.workspace.fs.readFile(file)).toString();
                
                // Parse registry URLs
                const registryMatches = content.matchAll(/registry\s*=\s*(.+)/gi);
                for (const match of registryMatches) {
                    const url = match[1].trim();
                    
                    if (url.includes('pkgs.dev.azure.com') || url.includes('pkgs.visualstudio.com')) {
                        this.feeds.push({
                            name: 'Azure Artifacts npm',
                            url,
                            type: 'npm',
                            isAzureArtifacts: true
                        });
                    }
                }

                // Parse scoped registries
                const scopedMatches = content.matchAll(/@[\w-]+:registry\s*=\s*(.+)/gi);
                for (const match of scopedMatches) {
                    const url = match[1].trim();
                    
                    if (url.includes('pkgs.dev.azure.com') || url.includes('pkgs.visualstudio.com')) {
                        this.feeds.push({
                            name: 'Azure Artifacts npm (scoped)',
                            url,
                            type: 'npm',
                            isAzureArtifacts: true
                        });
                    }
                }
            }
        } catch {
            // Ignore errors
        }
    }

    /**
     * Discover Python/PyPI feeds from pip.conf or pyproject.toml
     */
    private async discoverPyPIFeeds(): Promise<void> {
        // Check pip.conf
        try {
            const pipConfFiles = await vscode.workspace.findFiles(
                new vscode.RelativePattern(this.workspaceFolder, '**/pip.conf'),
                '**/node_modules/**',
                5
            );

            for (const file of pipConfFiles) {
                const content = (await vscode.workspace.fs.readFile(file)).toString();
                
                const indexMatches = content.matchAll(/index-url\s*=\s*(.+)/gi);
                for (const match of indexMatches) {
                    const url = match[1].trim();
                    
                    if (url.includes('pkgs.dev.azure.com') || url.includes('pkgs.visualstudio.com')) {
                        this.feeds.push({
                            name: 'Azure Artifacts PyPI',
                            url,
                            type: 'pypi',
                            isAzureArtifacts: true
                        });
                    }
                }
            }
        } catch {
            // Ignore errors
        }

        // Check pyproject.toml
        try {
            const pyprojectFiles = await vscode.workspace.findFiles(
                new vscode.RelativePattern(this.workspaceFolder, '**/pyproject.toml'),
                '**/node_modules/**',
                5
            );

            for (const file of pyprojectFiles) {
                const content = (await vscode.workspace.fs.readFile(file)).toString();
                
                // Look for Azure Artifacts URLs in [[tool.poetry.source]] or similar
                if (content.includes('pkgs.dev.azure.com') || content.includes('pkgs.visualstudio.com')) {
                    const urlMatches = content.matchAll(/url\s*=\s*["']([^"']+pkgs\.(?:dev\.azure\.com|visualstudio\.com)[^"']+)["']/gi);
                    for (const match of urlMatches) {
                        this.feeds.push({
                            name: 'Azure Artifacts PyPI',
                            url: match[1],
                            type: 'pypi',
                            isAzureArtifacts: true
                        });
                    }
                }
            }
        } catch {
            // Ignore errors
        }
    }

    /**
     * Add default public feeds as fallbacks
     */
    private addDefaultPublicFeeds(): void {
        // NuGet.org
        if (!this.feeds.some(f => f.type === 'nuget' && !f.isAzureArtifacts)) {
            this.feeds.push({
                name: 'nuget.org',
                url: 'https://api.nuget.org/v3/index.json',
                type: 'nuget',
                isAzureArtifacts: false
            });
        }

        // npm registry
        if (!this.feeds.some(f => f.type === 'npm' && !f.isAzureArtifacts)) {
            this.feeds.push({
                name: 'npmjs.com',
                url: 'https://registry.npmjs.org',
                type: 'npm',
                isAzureArtifacts: false
            });
        }

        // PyPI
        if (!this.feeds.some(f => f.type === 'pypi' && !f.isAzureArtifacts)) {
            this.feeds.push({
                name: 'pypi.org',
                url: 'https://pypi.org/pypi',
                type: 'pypi',
                isAzureArtifacts: false
            });
        }
    }

    /**
     * Detect package type from file path
     */
    detectPackageType(filePath: string): PackageType {
        const lowerPath = filePath.toLowerCase();
        
        if (lowerPath.endsWith('.csproj') || 
            lowerPath.endsWith('.props') || 
            lowerPath.includes('packages.config') ||
            lowerPath.endsWith('.fsproj') ||
            lowerPath.endsWith('.vbproj')) {
            return 'nuget';
        }
        
        if (lowerPath.endsWith('package.json')) {
            return 'npm';
        }
        
        if (lowerPath.endsWith('requirements.txt') || 
            lowerPath.endsWith('pyproject.toml') ||
            lowerPath.endsWith('setup.py') ||
            lowerPath.endsWith('pipfile')) {
            return 'pypi';
        }
        
        if (lowerPath.endsWith('pom.xml') || 
            lowerPath.endsWith('build.gradle') ||
            lowerPath.endsWith('build.gradle.kts')) {
            return 'maven';
        }
        
        if (lowerPath.endsWith('go.mod')) {
            return 'go';
        }
        
        if (lowerPath.endsWith('gemfile')) {
            return 'gem';
        }
        
        if (lowerPath.endsWith('cargo.toml')) {
            return 'cargo';
        }
        
        return 'unknown';
    }

    /**
     * Get discovered feeds for debugging
     */
    getDiscoveredFeeds(): PackageFeed[] {
        return [...this.feeds];
    }

    /**
     * Get latest version for a package - language agnostic
     */
    async getLatestVersion(packageName: string, packageType: PackageType): Promise<VersionInfo | null> {
        // Get feeds for this package type, prioritizing internal feeds
        const relevantFeeds = this.feeds
            .filter(f => f.type === packageType)
            .sort((a, b) => (b.isAzureArtifacts ? 1 : 0) - (a.isAzureArtifacts ? 1 : 0));

        console.log(`[PackageVersionService] Looking for ${packageName} (${packageType}) in ${relevantFeeds.length} feeds:`);
        relevantFeeds.forEach(f => console.log(`  - ${f.name}: ${f.url} (internal: ${f.isAzureArtifacts})`));

        if (relevantFeeds.length === 0) {
            console.log(`[PackageVersionService] No feeds found for package type: ${packageType}`);
            return null;
        }

        for (const feed of relevantFeeds) {
            try {
                console.log(`[PackageVersionService] Querying feed: ${feed.name}`);
                const version = await this.queryFeed(packageName, feed);
                if (version) {
                    return version;
                }
            } catch (error) {
                console.warn(`[PackageVersionService] Failed to query feed ${feed.name}:`, error);
            }
        }

        console.log(`[PackageVersionService] Could not find ${packageName} in any feed`);
        return null;
    }

    /**
     * Query a specific feed for package version
     */
    private async queryFeed(packageName: string, feed: PackageFeed): Promise<VersionInfo | null> {
        switch (feed.type) {
            case 'nuget':
                return this.queryNuGetFeed(packageName, feed);
            case 'npm':
                return this.queryNpmFeed(packageName, feed);
            case 'pypi':
                return this.queryPyPIFeed(packageName, feed);
            case 'maven':
                return this.queryMavenCentral(packageName);
            default:
                return null;
        }
    }

    /**
     * Query NuGet feed (Azure Artifacts or nuget.org)
     */
    private async queryNuGetFeed(packageName: string, feed: PackageFeed): Promise<VersionInfo | null> {
        try {
            if (feed.isAzureArtifacts) {
                // Azure Artifacts uses a different API
                return this.queryAzureArtifactsNuGet(packageName, feed);
            }

            // nuget.org flat container API
            const versionsUrl = `https://api.nuget.org/v3-flatcontainer/${packageName.toLowerCase()}/index.json`;

            const headers: Record<string, string> = {
                'Accept': 'application/json'
            };

            console.log(`[PackageVersionService] Querying nuget.org for ${packageName}: ${versionsUrl}`);
            const response = await fetch(versionsUrl, { headers });
            
            if (!response.ok) {
                console.log(`[PackageVersionService] nuget.org returned ${response.status} for ${packageName}`);
                return null;
            }

            const data = await response.json() as { versions?: string[] };
            
            if (data.versions && data.versions.length > 0) {
                // Get the latest non-prerelease version
                const stableVersions = data.versions.filter(v => !v.includes('-'));
                const latestVersion = stableVersions.length > 0 
                    ? stableVersions[stableVersions.length - 1]
                    : data.versions[data.versions.length - 1];

                console.log(`[PackageVersionService] Found version ${latestVersion} for ${packageName} on nuget.org`);
                return {
                    packageName,
                    latestVersion,
                    allVersions: data.versions.slice(-10), // Last 10 versions
                    source: feed.name,
                    isInternal: feed.isAzureArtifacts
                };
            }
        } catch (error) {
            console.error(`[PackageVersionService] NuGet query failed for ${packageName}:`, error);
        }

        return null;
    }

    /**
     * Query Azure Artifacts NuGet feed using REST API
     * URL format from nuget.config: https://pkgs.dev.azure.com/{org}/{project}/_packaging/{feed}/nuget/v3/index.json
     * API endpoint: https://pkgs.dev.azure.com/{org}/{project}/_apis/packaging/Feeds/{feed}/packages?packageNameQuery={packageName}&protocolType=NuGet
     */
    private async queryAzureArtifactsNuGet(packageName: string, feed: PackageFeed): Promise<VersionInfo | null> {
        try {
            // Parse the feed URL to extract org, project, and feed name
            // Format: https://pkgs.dev.azure.com/{org}/{project}/_packaging/{feed}/nuget/v3/index.json
            // or: https://pkgs.dev.azure.com/{org}/_packaging/{feed}/nuget/v3/index.json
            const feedUrl = feed.url;
            
            let apiUrl: string;
            let feedName: string;
            
            // Extract org and feed from URL
            const pkgsMatch = feedUrl.match(/https:\/\/pkgs\.dev\.azure\.com\/([^/]+)(?:\/([^/]+))?\/\s*_packaging\/([^/]+)/);
            
            if (pkgsMatch) {
                const org = pkgsMatch[1];
                const project = pkgsMatch[2]; // may be undefined for org-level feeds
                feedName = pkgsMatch[3];
                
                // Build the API URL
                if (project && project !== '_packaging') {
                    apiUrl = `https://pkgs.dev.azure.com/${org}/${project}/_apis/packaging/Feeds/${feedName}/packages?packageNameQuery=${encodeURIComponent(packageName)}&protocolType=NuGet&api-version=7.1-preview.1`;
                } else {
                    apiUrl = `https://pkgs.dev.azure.com/${org}/_apis/packaging/Feeds/${feedName}/packages?packageNameQuery=${encodeURIComponent(packageName)}&protocolType=NuGet&api-version=7.1-preview.1`;
                }
            } else {
                console.log(`[PackageVersionService] Could not parse Azure Artifacts URL: ${feedUrl}`);
                return null;
            }

            console.log(`[PackageVersionService] Querying Azure Artifacts for ${packageName}: ${apiUrl}`);

            const headers: Record<string, string> = {
                'Accept': 'application/json'
            };

            if (this.adoToken) {
                headers['Authorization'] = `Basic ${Buffer.from(':' + this.adoToken).toString('base64')}`;
            } else {
                console.log(`[PackageVersionService] No ADO token available for Azure Artifacts query`);
                return null;
            }

            const response = await fetch(apiUrl, { headers });
            
            if (!response.ok) {
                const errorText = await response.text().catch(() => 'Unknown error');
                console.log(`[PackageVersionService] Azure Artifacts returned ${response.status} for ${packageName}: ${errorText.substring(0, 200)}`);
                return null;
            }

            const data = await response.json() as { 
                count?: number;
                value?: Array<{
                    name: string;
                    versions?: Array<{
                        version: string;
                        isLatest?: boolean;
                    }>;
                }>;
            };

            // Find exact package match
            const pkg = data.value?.find(p => p.name.toLowerCase() === packageName.toLowerCase());
            
            if (pkg && pkg.versions && pkg.versions.length > 0) {
                // Get the latest version
                const latestVersion = pkg.versions.find(v => v.isLatest)?.version 
                    || pkg.versions[0].version;

                console.log(`[PackageVersionService] Found version ${latestVersion} for ${packageName} on Azure Artifacts (${feedName})`);
                return {
                    packageName,
                    latestVersion,
                    allVersions: pkg.versions.map(v => v.version).slice(0, 10),
                    source: `Azure Artifacts (${feedName})`,
                    isInternal: true
                };
            } else {
                console.log(`[PackageVersionService] Package ${packageName} not found in Azure Artifacts feed ${feedName}`);
            }
        } catch (error) {
            console.error(`[PackageVersionService] Azure Artifacts query failed for ${packageName}:`, error);
        }

        return null;
    }

    /**
     * Query npm feed (Azure Artifacts or npmjs.com)
     */
    private async queryNpmFeed(packageName: string, feed: PackageFeed): Promise<VersionInfo | null> {
        try {
            const registryUrl = feed.url.replace(/\/$/, '');
            const packageUrl = `${registryUrl}/${encodeURIComponent(packageName)}`;

            const headers: Record<string, string> = {
                'Accept': 'application/json'
            };

            if (feed.isAzureArtifacts && this.adoToken) {
                headers['Authorization'] = `Basic ${Buffer.from(':' + this.adoToken).toString('base64')}`;
            }

            const response = await fetch(packageUrl, { headers });
            
            if (!response.ok) {
                return null;
            }

            const data = await response.json() as { 
                'dist-tags'?: { latest?: string };
                versions?: Record<string, unknown>;
            };
            
            if (data['dist-tags']?.latest) {
                return {
                    packageName,
                    latestVersion: data['dist-tags'].latest,
                    allVersions: data.versions ? Object.keys(data.versions).slice(-10) : undefined,
                    source: feed.name,
                    isInternal: feed.isAzureArtifacts
                };
            }
        } catch (error) {
            console.error(`npm query failed for ${packageName}:`, error);
        }

        return null;
    }

    /**
     * Query PyPI feed (Azure Artifacts or pypi.org)
     */
    private async queryPyPIFeed(packageName: string, feed: PackageFeed): Promise<VersionInfo | null> {
        try {
            let packageUrl: string;

            if (feed.isAzureArtifacts) {
                // Azure Artifacts PyPI simple API
                const baseUrl = feed.url.replace(/\/$/, '');
                packageUrl = `${baseUrl}/${packageName}/json`;
            } else {
                // pypi.org JSON API
                packageUrl = `https://pypi.org/pypi/${packageName}/json`;
            }

            const headers: Record<string, string> = {
                'Accept': 'application/json'
            };

            if (feed.isAzureArtifacts && this.adoToken) {
                headers['Authorization'] = `Basic ${Buffer.from(':' + this.adoToken).toString('base64')}`;
            }

            const response = await fetch(packageUrl, { headers });
            
            if (!response.ok) {
                return null;
            }

            const data = await response.json() as {
                info?: { version?: string };
                releases?: Record<string, unknown>;
            };
            
            if (data.info?.version) {
                return {
                    packageName,
                    latestVersion: data.info.version,
                    allVersions: data.releases ? Object.keys(data.releases).slice(-10) : undefined,
                    source: feed.name,
                    isInternal: feed.isAzureArtifacts
                };
            }
        } catch (error) {
            console.error(`PyPI query failed for ${packageName}:`, error);
        }

        return null;
    }

    /**
     * Query Maven Central for Java packages
     */
    private async queryMavenCentral(packageName: string): Promise<VersionInfo | null> {
        try {
            // Parse groupId:artifactId format
            const parts = packageName.split(':');
            if (parts.length !== 2) {
                return null;
            }
            const [groupId, artifactId] = parts;

            const searchUrl = `https://search.maven.org/solrsearch/select?q=g:"${groupId}"+AND+a:"${artifactId}"&rows=1&wt=json`;

            const response = await fetch(searchUrl, {
                headers: { 'Accept': 'application/json' }
            });
            
            if (!response.ok) {
                return null;
            }

            const data = await response.json() as {
                response?: {
                    docs?: Array<{ latestVersion?: string }>;
                };
            };
            
            if (data.response?.docs?.[0]?.latestVersion) {
                return {
                    packageName,
                    latestVersion: data.response.docs[0].latestVersion,
                    source: 'Maven Central',
                    isInternal: false
                };
            }
        } catch (error) {
            console.error(`Maven query failed for ${packageName}:`, error);
        }

        return null;
    }
}

/**
 * Factory function to create PackageVersionService
 */
export function createPackageVersionService(workspaceFolder: vscode.WorkspaceFolder): PackageVersionService {
    return new PackageVersionService(workspaceFolder);
}
