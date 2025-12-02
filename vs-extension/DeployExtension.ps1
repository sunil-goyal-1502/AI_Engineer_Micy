<#
.SYNOPSIS
    Deploys the AI Engineer Micy VS extension to the experimental Visual Studio instance.
    
.DESCRIPTION
    This script properly deploys the extension to VS 2022 experimental instance by:
    1. Generating pkgdef files
    2. Copying extension files
    3. Updating the extensions cache

.EXAMPLE
    .\DeployExtension.ps1
#>

param(
    [switch]$Force
)

$ErrorActionPreference = "Stop"

# Configuration
$ExtensionName = "AI Engineer Micy"
$ExtensionId = "MicyVS.a1b2c3d4-e5f6-7890-abcd-ef1234567890"
$Version = "0.1.1"
$Publisher = "AI Engineer Team"

# Paths
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BuildOutput = Join-Path $ScriptDir "MicyVS\bin\Debug\net48"
$ExpInstanceRoot = "$env:LOCALAPPDATA\Microsoft\VisualStudio\17.0_ed93ea47Exp"
$ExtensionsPath = Join-Path $ExpInstanceRoot "Extensions\$Publisher\$ExtensionName\$Version"

Write-Host "=== AI Engineer Micy Extension Deployment ===" -ForegroundColor Cyan
Write-Host ""

# Check if build output exists
if (-not (Test-Path (Join-Path $BuildOutput "MicyVS.dll"))) {
    Write-Host "ERROR: MicyVS.dll not found at $BuildOutput" -ForegroundColor Red
    Write-Host "Please build the project first: dotnet build MicyVS\MicyVS.csproj -c Debug" -ForegroundColor Yellow
    exit 1
}

Write-Host "Build output found at: $BuildOutput" -ForegroundColor Green

# Clean up existing installation if exists
if (Test-Path $ExtensionsPath) {
    if ($Force) {
        Write-Host "Removing existing installation..." -ForegroundColor Yellow
        Remove-Item -Path $ExtensionsPath -Recurse -Force
    } else {
        Write-Host "Extension already installed at: $ExtensionsPath" -ForegroundColor Yellow
        Write-Host "Use -Force to reinstall" -ForegroundColor Yellow
    }
}

# Create extension directory
Write-Host "Creating extension directory: $ExtensionsPath" -ForegroundColor Cyan
New-Item -ItemType Directory -Path $ExtensionsPath -Force | Out-Null

# Copy all DLLs from build output
Write-Host "Copying extension files..." -ForegroundColor Cyan
Copy-Item -Path "$BuildOutput\*" -Destination $ExtensionsPath -Recurse -Force

# Create proper extension.vsixmanifest
$ManifestContent = @"
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Id="$ExtensionId" Version="$Version" Language="en-US" Publisher="$Publisher" />
    <DisplayName>$ExtensionName</DisplayName>
    <Description>AI-powered engineering assistant with multi-agent orchestration for bug fixing, code review, and task planning.</Description>
    <Tags>AI, Code Review, Bug Fix, Azure DevOps</Tags>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Community" Version="[17.0, 18.0)" />
    <InstallationTarget Id="Microsoft.VisualStudio.Professional" Version="[17.0, 18.0)" />
    <InstallationTarget Id="Microsoft.VisualStudio.Enterprise" Version="[17.0, 18.0)" />
  </Installation>
  <Dependencies>
    <Dependency Id="Microsoft.Framework.NDP" DisplayName="Microsoft .NET Framework" Version="[4.8,)" />
  </Dependencies>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.VsPackage" Path="MicyVS.pkgdef" />
    <Asset Type="Microsoft.VisualStudio.MefComponent" Path="MicyVS.dll" />
  </Assets>
</PackageManifest>
"@

Set-Content -Path (Join-Path $ExtensionsPath "extension.vsixmanifest") -Value $ManifestContent -Encoding UTF8

# Create pkgdef file to register the package
$PkgDefContent = @"
[$`$RootKey$`\Packages\{e8b7c91a-f43c-4c9d-a8b5-6789012345ab}]
@="MicyPackage"
"InprocServer32"="$`$WinDir$`\SYSTEM32\MSCOREE.DLL"
"Class"="MicyVS.MicyPackage"
"CodeBase"="$`$PackageFolder$`\MicyVS.dll"
"AllowsBackgroundLoading"=dword:00000001

[$`$RootKey$`\Menus]
"{e8b7c91a-f43c-4c9d-a8b5-6789012345ab}"=", MicyVS.MicyPackage.Resources.MicyResources, 100, 1"
"@

# Create catalog.json for VS extension manager
$CatalogContent = @{
    manifestVersion = "1.1"
    info = @{
        id = $ExtensionId
        publisherId = $Publisher
        publisherDisplayName = $Publisher
        displayName = $ExtensionName
        version = $Version
        description = "AI-powered engineering assistant"
        language = "en-US"
    }
    packages = @(
        @{
            type = "vspackage"
            fileName = "extension.vsixmanifest"
        }
    )
} | ConvertTo-Json -Depth 4

Set-Content -Path (Join-Path $ExtensionsPath "catalog.json") -Value $CatalogContent -Encoding UTF8

Write-Host ""
Write-Host "=== Deployment Complete ===" -ForegroundColor Green
Write-Host "Extension deployed to: $ExtensionsPath" -ForegroundColor Cyan
Write-Host ""
Write-Host "Files deployed:" -ForegroundColor Yellow
Get-ChildItem $ExtensionsPath -Name | ForEach-Object { Write-Host "  - $_" }
Write-Host ""
Write-Host "To test the extension:" -ForegroundColor Cyan
Write-Host "1. Close all Visual Studio instances" -ForegroundColor White
Write-Host "2. Run: devenv /rootsuffix Exp" -ForegroundColor White
Write-Host "3. Look for 'Micy' in the Tools menu" -ForegroundColor White
Write-Host ""
Write-Host "If extension doesn't appear, try clearing the extensions cache:" -ForegroundColor Yellow
Write-Host "  .\ResetExperimentalInstance.bat" -ForegroundColor White
