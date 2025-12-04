package com.micy.services

import com.google.gson.Gson
import com.google.gson.JsonObject
import com.google.gson.JsonParser
import com.intellij.openapi.components.Service
import com.intellij.openapi.diagnostic.Logger
import com.micy.models.*
import com.micy.settings.MicySettings
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.Base64
import java.util.concurrent.TimeUnit

/**
 * Service for interacting with Azure DevOps REST API
 * Port of VS extension AzureDevOpsService.cs with identical functionality
 */
@Service(Service.Level.APP)
class AzureDevOpsService {
    
    private val logger = Logger.getInstance(AzureDevOpsService::class.java)
    private val gson = Gson()
    
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(30, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()
    
    companion object {
        fun getInstance(): AzureDevOpsService {
            return com.intellij.openapi.application.ApplicationManager.getApplication()
                .getService(AzureDevOpsService::class.java)
        }
    }
    
    /**
     * Get authorization header for API calls
     */
    private fun getAuthHeader(): String? {
        val settings = MicySettings.getInstance()
        
        return if (settings.useAzureAuth) {
            // Try Azure CLI authentication
            getAzureCliToken()?.let { "Bearer $it" }
        } else {
            // Use PAT authentication
            val pat = settings.personalAccessToken
            if (pat.isNotEmpty()) {
                val credentials = Base64.getEncoder().encodeToString(":$pat".toByteArray())
                "Basic $credentials"
            } else null
        }
    }
    
    /**
     * Find Azure CLI executable path
     * On Windows, az is installed as az.cmd and may not be in PATH for GUI apps
     */
    private fun findAzureCli(): String? {
        val isWindows = System.getProperty("os.name").lowercase().contains("windows")
        
        if (isWindows) {
            // Common Azure CLI installation paths on Windows
            val possiblePaths = listOf(
                "C:\\Program Files\\Microsoft SDKs\\Azure\\CLI2\\wbin\\az.cmd",
                "C:\\Program Files (x86)\\Microsoft SDKs\\Azure\\CLI2\\wbin\\az.cmd",
                System.getenv("LOCALAPPDATA")?.let { "$it\\Programs\\Microsoft SDKs\\Azure\\CLI2\\wbin\\az.cmd" },
                System.getenv("ProgramFiles")?.let { "$it\\Microsoft SDKs\\Azure\\CLI2\\wbin\\az.cmd" },
                System.getenv("ProgramFiles(x86)")?.let { "$it\\Microsoft SDKs\\Azure\\CLI2\\wbin\\az.cmd" }
            ).filterNotNull()
            
            for (path in possiblePaths) {
                if (java.io.File(path).exists()) {
                    logger.info("Found Azure CLI at: $path")
                    return path
                }
            }
            
            // Try to find via where command
            try {
                val proc = ProcessBuilder("cmd.exe", "/c", "where", "az.cmd")
                    .redirectErrorStream(true)
                    .start()
                val output = proc.inputStream.bufferedReader().readText().trim()
                proc.waitFor()
                if (proc.exitValue() == 0 && output.isNotEmpty()) {
                    val firstPath = output.lines().firstOrNull()?.trim()
                    if (firstPath != null && java.io.File(firstPath).exists()) {
                        logger.info("Found Azure CLI via where: $firstPath")
                        return firstPath
                    }
                }
            } catch (e: Exception) {
                logger.warn("Could not find az via where command: ${e.message}")
            }
            
            return null
        } else {
            // On Unix, just use 'az' and rely on PATH
            return "az"
        }
    }
    
    /**
     * Check if Azure CLI is installed
     */
    fun isAzureCliInstalled(): Boolean {
        return findAzureCli() != null
    }
    
    /**
     * Get Azure CLI installation status with details
     */
    fun getAzureCliStatus(): Pair<Boolean, String> {
        val azPath = findAzureCli()
        if (azPath == null) {
            return Pair(false, """Azure CLI not found. 

Checked locations:
- C:\\Program Files\\Microsoft SDKs\\Azure\\CLI2\\wbin\\az.cmd
- C:\\Program Files (x86)\\Microsoft SDKs\\Azure\\CLI2\\wbin\\az.cmd

Please install Azure CLI from:
https://docs.microsoft.com/en-us/cli/azure/install-azure-cli-windows

After installation, restart Android Studio.""")
        }
        return Pair(true, "Azure CLI found at: $azPath")
    }
    
    /**
     * Check if user is logged into Azure CLI
     */
    fun isAzureCliLoggedIn(): Boolean {
        val azPath = findAzureCli() ?: return false
        return try {
            val isWindows = System.getProperty("os.name").lowercase().contains("windows")
            val pb = if (isWindows) {
                ProcessBuilder(azPath, "account", "show")
            } else {
                ProcessBuilder("az", "account", "show")
            }
            val proc = pb.redirectErrorStream(true).start()
            proc.waitFor()
            proc.exitValue() == 0
        } catch (e: Exception) {
            false
        }
    }
    
    /**
     * Trigger interactive Azure login - opens browser for authentication
     * Returns true if login was initiated successfully
     */
    fun triggerInteractiveLogin(onComplete: (Boolean, String) -> Unit) {
        val azPath = findAzureCli()
        if (azPath == null) {
            onComplete(false, "Azure CLI not found. Please install it first.")
            return
        }
        
        Thread {
            try {
                val isWindows = System.getProperty("os.name").lowercase().contains("windows")
                
                // Use 'az login' which opens the default browser for interactive login
                val processBuilder = if (isWindows) {
                    ProcessBuilder(azPath, "login", 
                        "--scope", "499b84ac-1321-427f-aa17-267ca6975798/.default")
                } else {
                    ProcessBuilder("az", "login",
                        "--scope", "499b84ac-1321-427f-aa17-267ca6975798/.default")
                }
                
                logger.info("Running: ${processBuilder.command().joinToString(" ")}")
                
                val process = processBuilder
                    .redirectErrorStream(true)
                    .start()
                
                val output = process.inputStream.bufferedReader().readText()
                val exitCode = process.waitFor()
                
                if (exitCode == 0) {
                    logger.info("Azure interactive login successful")
                    onComplete(true, "Login successful! You can now use Azure DevOps features.")
                } else {
                    logger.warn("Azure interactive login failed: $output")
                    onComplete(false, "Login failed: $output")
                }
            } catch (e: Exception) {
                logger.error("Error during interactive login: ${e.message}", e)
                onComplete(false, "Error: ${e.message}")
            }
        }.start()
    }
    
    /**
     * Get token from Azure CLI (az login)
     */
    private fun getAzureCliToken(): String? {
        val azPath = findAzureCli() ?: return null
        
        return try {
            val isWindows = System.getProperty("os.name").lowercase().contains("windows")
            val processBuilder = if (isWindows) {
                ProcessBuilder(azPath, "account", "get-access-token",
                    "--resource", "499b84ac-1321-427f-aa17-267ca6975798",
                    "--query", "accessToken", "-o", "tsv")
            } else {
                ProcessBuilder("az", "account", "get-access-token", 
                    "--resource", "499b84ac-1321-427f-aa17-267ca6975798",
                    "--query", "accessToken", "-o", "tsv")
            }
            
            val process = processBuilder
                .redirectErrorStream(true)
                .start()
            
            val token = process.inputStream.bufferedReader().readText().trim()
            val exitCode = process.waitFor()
            
            if (exitCode == 0 && token.isNotEmpty() && !token.startsWith("ERROR") && !token.contains("'az' is not recognized")) {
                logger.info("Azure CLI authentication successful")
                token
            } else {
                logger.warn("Azure CLI authentication failed: $token")
                null
            }
        } catch (e: Exception) {
            logger.warn("Azure CLI not available: ${e.message}")
            null
        }
    }
    
    /**
     * Parse an Azure DevOps URL to extract components
     * Supports both dev.azure.com and visualstudio.com formats
     */
    fun parseUrl(url: String): ParsedAdoUrl? {
        return try {
            if (!url.contains("dev.azure.com") && !url.contains("visualstudio.com")) {
                return null
            }
            
            val uri = java.net.URI(url)
            val pathParts = uri.path.split("/").filter { it.isNotEmpty() }
            
            val result = ParsedAdoUrl()
            
            // Parse dev.azure.com format: /org/project/_git/repo/pullrequest/123
            if (url.contains("dev.azure.com")) {
                if (pathParts.isNotEmpty()) {
                    result.organization = "https://dev.azure.com/${pathParts[0]}"
                }
                if (pathParts.size >= 2) {
                    result.project = pathParts[1]
                }
                
                // Extract repo name
                val gitIndex = pathParts.indexOf("_git")
                if (gitIndex != -1 && pathParts.size > gitIndex + 1) {
                    result.repoName = pathParts[gitIndex + 1].split("?")[0]
                }
                
                // Extract PR ID
                val prIndex = pathParts.indexOf("pullrequest")
                if (prIndex != -1 && pathParts.size > prIndex + 1) {
                    result.pullRequestId = pathParts[prIndex + 1].split("?")[0]
                }
                
                // Extract Work Item ID
                val editIndex = pathParts.indexOf("edit")
                if (pathParts.contains("_workitems") && editIndex != -1 && pathParts.size > editIndex + 1) {
                    result.workItemId = pathParts[editIndex + 1].split("?")[0]
                }
            }
            // Parse visualstudio.com format: /project/_git/repo/pullrequest/123
            else if (url.contains("visualstudio.com")) {
                val hostParts = uri.host.split(".")
                result.organization = "https://${hostParts[0]}.visualstudio.com"
                
                if (pathParts.isNotEmpty()) {
                    result.project = pathParts[0]
                }
                
                // Extract repo name
                val gitIndex = pathParts.indexOf("_git")
                if (gitIndex != -1 && pathParts.size > gitIndex + 1) {
                    result.repoName = pathParts[gitIndex + 1].split("?")[0]
                }
                
                // Extract PR ID
                val prIndex = pathParts.indexOf("pullrequest")
                if (prIndex != -1 && pathParts.size > prIndex + 1) {
                    result.pullRequestId = pathParts[prIndex + 1].split("?")[0]
                }
                
                // Extract Work Item ID
                val editIndex = pathParts.indexOf("edit")
                if (pathParts.contains("_workitems") && editIndex != -1 && pathParts.size > editIndex + 1) {
                    result.workItemId = pathParts[editIndex + 1].split("?")[0]
                }
            }
            
            result
        } catch (e: Exception) {
            logger.warn("Error parsing ADO URL: ${e.message}")
            null
        }
    }
    
    /**
     * Fetch PR data from Azure DevOps
     */
    fun fetchPullRequest(prUrl: String): PullRequestData? {
        val parsed = parseUrl(prUrl) ?: run {
            logger.warn("Invalid PR URL format: $prUrl")
            return null
        }
        
        if (parsed.pullRequestId.isNullOrEmpty()) {
            logger.warn("No PR ID found in URL: $prUrl")
            return null
        }
        
        val authHeader = getAuthHeader() ?: run {
            logger.warn("Authentication failed. Please configure in Settings > Tools > AI Engineer Micy")
            return null
        }
        
        return try {
            val apiUrl = "${parsed.organization}/${parsed.project}/_apis/git/pullrequests/${parsed.pullRequestId}?api-version=7.0"
            
            val request = Request.Builder()
                .url(apiUrl)
                .header("Authorization", authHeader)
                .header("Accept", "application/json")
                .get()
                .build()
            
            val response = httpClient.newCall(request).execute()
            if (!response.isSuccessful) {
                logger.warn("Failed to fetch PR: ${response.code} ${response.message}")
                return null
            }
            
            val json = JsonParser.parseString(response.body?.string()).asJsonObject
            
            val prData = PullRequestData(
                id = json.get("pullRequestId")?.asString ?: "",
                title = json.get("title")?.asString ?: "",
                description = json.get("description")?.asString ?: "",
                author = json.getAsJsonObject("createdBy")?.get("displayName")?.asString ?: "",
                sourceBranch = json.get("sourceRefName")?.asString?.replace("refs/heads/", "") ?: "",
                targetBranch = json.get("targetRefName")?.asString?.replace("refs/heads/", "") ?: "",
                repoId = json.getAsJsonObject("repository")?.get("id")?.asString ?: "",
                organization = parsed.organization,
                project = parsed.project,
                files = mutableListOf()
            )
            
            // Fetch file changes
            prData.files.addAll(fetchPRFiles(parsed, prData.repoId, authHeader))
            
            prData
        } catch (e: Exception) {
            logger.error("Error fetching PR: ${e.message}", e)
            null
        }
    }
    
    /**
     * Fetch files changed in a PR
     */
    private fun fetchPRFiles(parsed: ParsedAdoUrl, repoId: String, authHeader: String): List<FileChange> {
        val files = mutableListOf<FileChange>()
        
        try {
            // Get iterations
            val iterUrl = "${parsed.organization}/${parsed.project}/_apis/git/repositories/$repoId/pullrequests/${parsed.pullRequestId}/iterations?api-version=7.0"
            
            val iterRequest = Request.Builder()
                .url(iterUrl)
                .header("Authorization", authHeader)
                .header("Accept", "application/json")
                .get()
                .build()
            
            val iterResponse = httpClient.newCall(iterRequest).execute()
            if (!iterResponse.isSuccessful) return files
            
            val iterJson = JsonParser.parseString(iterResponse.body?.string()).asJsonObject
            val iterations = iterJson.getAsJsonArray("value") ?: return files
            
            if (iterations.size() == 0) return files
            
            val latestIteration = iterations[iterations.size() - 1].asJsonObject.get("id")?.asString ?: return files
            
            // Get changes
            val changesUrl = "${parsed.organization}/${parsed.project}/_apis/git/repositories/$repoId/pullrequests/${parsed.pullRequestId}/iterations/$latestIteration/changes?api-version=7.0"
            
            val changesRequest = Request.Builder()
                .url(changesUrl)
                .header("Authorization", authHeader)
                .header("Accept", "application/json")
                .get()
                .build()
            
            val changesResponse = httpClient.newCall(changesRequest).execute()
            if (!changesResponse.isSuccessful) return files
            
            val changesJson = JsonParser.parseString(changesResponse.body?.string()).asJsonObject
            val changeEntries = changesJson.getAsJsonArray("changeEntries") ?: return files
            
            for (change in changeEntries) {
                try {
                    val changeObj = change.asJsonObject
                    
                    // Handle changeType - can be int or string
                    val changeTypeValue = changeObj.get("changeType")
                    val changeTypeInt = when {
                        changeTypeValue?.isJsonPrimitive == true && changeTypeValue.asJsonPrimitive.isNumber -> 
                            changeTypeValue.asInt
                        changeTypeValue?.isJsonPrimitive == true && changeTypeValue.asJsonPrimitive.isString -> 
                            when (changeTypeValue.asString.lowercase()) {
                                "add" -> 1
                                "edit" -> 2
                                "delete" -> 16
                                "rename" -> 4
                                else -> 2
                            }
                        else -> 2
                    }
                    
                    val itemObj = changeObj.getAsJsonObject("item")
                    val originalObjectId = itemObj?.get("originalObjectId")?.asString
                    val file = FileChange(
                        path = itemObj?.get("path")?.asString ?: "",
                        changeType = getChangeTypeLabel(changeTypeInt),
                        objectId = itemObj?.get("objectId")?.asString,
                        content = null,
                        originalObjectId = originalObjectId
                    )
                    
                    // Track file for potential content fetch later (we'll fetch in prioritized order)
                    if (file.changeType != "delete" && !file.objectId.isNullOrEmpty()) {
                        try {
                            // Fetch new content
                            val contentUrl = "${parsed.organization}/${parsed.project}/_apis/git/repositories/$repoId/blobs/${file.objectId}?api-version=7.0&\$format=text"
                            
                            val contentRequest = Request.Builder()
                                .url(contentUrl)
                                .header("Authorization", authHeader)
                                .get()
                                .build()
                            
                            val contentResponse = httpClient.newCall(contentRequest).execute()
                            if (contentResponse.isSuccessful) {
                                var content = contentResponse.body?.string() ?: ""
                                if (content.length > 10000) {
                                    content = content.substring(0, 10000) + "\n... (truncated)"
                                }
                                file.content = content
                            }
                            
                            // Fetch original content for edit changes (to compute diff)
                            if (file.changeType == "edit" && !originalObjectId.isNullOrEmpty()) {
                                val origContentUrl = "${parsed.organization}/${parsed.project}/_apis/git/repositories/$repoId/blobs/$originalObjectId?api-version=7.0&\$format=text"
                                
                                val origRequest = Request.Builder()
                                    .url(origContentUrl)
                                    .header("Authorization", authHeader)
                                    .get()
                                    .build()
                                
                                val origResponse = httpClient.newCall(origRequest).execute()
                                if (origResponse.isSuccessful) {
                                    var origContent = origResponse.body?.string() ?: ""
                                    if (origContent.length > 10000) {
                                        origContent = origContent.substring(0, 10000) + "\n... (truncated)"
                                    }
                                    file.originalContent = origContent
                                    
                                    // Compute changed lines
                                    file.changedLines = computeChangedLines(origContent, file.content ?: "")
                                }
                            } else if (file.changeType == "add") {
                                // For new files, all lines are changed
                                file.changedLines = (1..(file.content?.lines()?.size ?: 0)).toList()
                            }
                        } catch (e: Exception) {
                            logger.warn("Error fetching file content: ${e.message}")
                        }
                    }
                    
                    files.add(file)
                } catch (e: Exception) {
                    logger.warn("Error processing change entry: ${e.message}")
                }
            }
        } catch (e: Exception) {
            logger.error("Error fetching PR files: ${e.message}", e)
        }
        
        // Limit to 10 files with content, prioritizing by change type
        // Priority: edit (modified) > add (new) > rename
        val filesWithContent = files.filter { !it.content.isNullOrEmpty() }
        val filesWithoutContent = files.filter { it.content.isNullOrEmpty() }
        
        if (filesWithContent.size > 10) {
            // Sort by priority: edit first, then add, then others
            val sortedFilesWithContent = filesWithContent.sortedWith(
                compareBy { file ->
                    when (file.changeType) {
                        "edit" -> 0  // Modified files first
                        "add" -> 1   // New files second  
                        else -> 2    // Others last
                    }
                }
            )
            
            // Keep top 10 with content, nullify content for rest
            val filesToKeepContent = sortedFilesWithContent.take(10).map { it.path }.toSet()
            for (file in files) {
                if (!file.content.isNullOrEmpty() && file.path !in filesToKeepContent) {
                    file.content = null
                    file.originalContent = null
                    file.changedLines = null
                }
            }
            
            logger.info("Limited to 10 files with content out of ${filesWithContent.size}")
        }
        
        return files
    }
    
    /**
     * Fetch bug/work item details from Azure DevOps
     */
    fun fetchWorkItem(workItemIdOrUrl: String): WorkItemData? {
        val parsed = parseUrl(workItemIdOrUrl)
        
        val workItemId: String
        val organization: String
        val project: String
        
        if (parsed != null && !parsed.workItemId.isNullOrEmpty()) {
            workItemId = parsed.workItemId!!
            organization = parsed.organization ?: return null
            project = parsed.project ?: return null
        } else {
            // Assume it's just an ID - use configured org
            val settings = MicySettings.getInstance()
            if (settings.organizationUrl.isEmpty() || settings.defaultProject.isEmpty()) {
                logger.warn("ADO not configured. Please set up in Settings > Tools > AI Engineer Micy")
                return null
            }
            workItemId = workItemIdOrUrl
            organization = settings.organizationUrl
            project = settings.defaultProject
        }
        
        val authHeader = getAuthHeader() ?: run {
            logger.warn("Authentication failed")
            return null
        }
        
        return try {
            val apiUrl = "$organization/$project/_apis/wit/workitems/$workItemId?api-version=7.0"
            
            val request = Request.Builder()
                .url(apiUrl)
                .header("Authorization", authHeader)
                .header("Accept", "application/json")
                .get()
                .build()
            
            val response = httpClient.newCall(request).execute()
            if (!response.isSuccessful) {
                logger.warn("Failed to fetch work item: ${response.code}")
                return null
            }
            
            val json = JsonParser.parseString(response.body?.string()).asJsonObject
            val fields = json.getAsJsonObject("fields")
            
            WorkItemData(
                id = json.get("id")?.asString ?: workItemId,
                title = fields?.get("System.Title")?.asString ?: "",
                description = fields?.get("System.Description")?.asString 
                    ?: fields?.get("Microsoft.VSTS.TCM.ReproSteps")?.asString ?: "",
                reproSteps = fields?.get("Microsoft.VSTS.TCM.ReproSteps")?.asString,
                stackTrace = fields?.get("Microsoft.VSTS.TCM.SystemInfo")?.asString,
                severity = fields?.get("Microsoft.VSTS.Common.Severity")?.asString,
                areaPath = fields?.get("System.AreaPath")?.asString,
                organization = organization,
                project = project
            )
        } catch (e: Exception) {
            logger.error("Error fetching work item: ${e.message}", e)
            null
        }
    }
    
    /**
     * Fetch bug data from a URL
     */
    fun fetchBug(bugUrl: String): BugData? {
        val parsed = parseUrl(bugUrl) ?: run {
            logger.warn("Invalid bug URL format")
            return null
        }
        
        if (parsed.workItemId.isNullOrEmpty()) {
            logger.warn("No work item ID found in URL")
            return null
        }
        
        val workItem = fetchWorkItem(bugUrl) ?: return null
        
        return BugData(
            id = workItem.id,
            title = workItem.title,
            description = workItem.description,
            reproSteps = workItem.reproSteps,
            severity = workItem.severity ?: "Unknown",
            priority = "Unknown",
            state = "Unknown",
            organization = workItem.organization,
            project = workItem.project
        )
    }
    
    /**
     * Post a review comment to a PR
     */
    fun postPRComment(pr: PullRequestData, comment: ReviewComment): Boolean {
        val authHeader = getAuthHeader() ?: return false
        
        return try {
            val threadBody = mapOf(
                "comments" to listOf(
                    mapOf(
                        "parentCommentId" to 0,
                        "content" to formatCommentForADO(comment),
                        "commentType" to 1
                    )
                ),
                "status" to if (comment.severity == "critical") 1 else 0,
                "threadContext" to mapOf(
                    "filePath" to comment.filePath,
                    "rightFileStart" to mapOf("line" to comment.line, "offset" to 1),
                    "rightFileEnd" to mapOf("line" to comment.line, "offset" to 1)
                )
            )
            
            val apiUrl = "${pr.organization}/${pr.project}/_apis/git/repositories/${pr.repoId}/pullRequests/${pr.id}/threads?api-version=7.0"
            
            val request = Request.Builder()
                .url(apiUrl)
                .header("Authorization", authHeader)
                .header("Content-Type", "application/json")
                .post(gson.toJson(threadBody).toRequestBody("application/json".toMediaType()))
                .build()
            
            val response = httpClient.newCall(request).execute()
            response.isSuccessful
        } catch (e: Exception) {
            logger.error("Error posting comment: ${e.message}", e)
            false
        }
    }
    
    /**
     * Post a summary comment to PR (not file-specific)
     */
    fun postPRSummaryComment(pr: PullRequestData, summaryContent: String): Boolean {
        val authHeader = getAuthHeader() ?: return false
        
        return try {
            val threadBody = mapOf(
                "comments" to listOf(
                    mapOf(
                        "parentCommentId" to 0,
                        "content" to summaryContent,
                        "commentType" to 1
                    )
                ),
                "status" to 1
            )
            
            val apiUrl = "${pr.organization}/${pr.project}/_apis/git/repositories/${pr.repoId}/pullRequests/${pr.id}/threads?api-version=7.0"
            
            val request = Request.Builder()
                .url(apiUrl)
                .header("Authorization", authHeader)
                .header("Content-Type", "application/json")
                .post(gson.toJson(threadBody).toRequestBody("application/json".toMediaType()))
                .build()
            
            val response = httpClient.newCall(request).execute()
            response.isSuccessful
        } catch (e: Exception) {
            logger.error("Error posting summary comment: ${e.message}", e)
            false
        }
    }
    
    /**
     * Test the ADO connection with detailed result
     */
    fun testConnection(): Boolean {
        return testConnectionWithDetails().first
    }
    
    /**
     * Test ADO connection and return detailed result
     */
    fun testConnectionWithDetails(): Pair<Boolean, String> {
        val settings = MicySettings.getInstance()
        
        if (settings.organizationUrl.isEmpty()) {
            return Pair(false, "Organization URL not configured. Go to Settings → Tools → AI Engineer Micy")
        }
        
        // Try Azure CLI auth first if enabled
        if (settings.useAzureAuth) {
            val token = getAzureCliToken()
            if (token == null) {
                // Check if az CLI is installed
                val azCheck = try {
                    val isWindows = System.getProperty("os.name").lowercase().contains("windows")
                    val pb = if (isWindows) {
                        ProcessBuilder("cmd.exe", "/c", "az", "--version")
                    } else {
                        ProcessBuilder("az", "--version")
                    }
                    val proc = pb.redirectErrorStream(true).start()
                    val output = proc.inputStream.bufferedReader().readText()
                    proc.waitFor()
                    if (proc.exitValue() == 0) "installed" else "error: $output"
                } catch (e: Exception) {
                    "not installed: ${e.message}"
                }
                
                if (azCheck != "installed") {
                    return Pair(false, """Azure CLI authentication failed. 
                        
Options:
1. Install Azure CLI and run 'az login'
2. Disable 'Use Azure Auth' in settings and provide a PAT

Azure CLI status: $azCheck""")
                }
                
                return Pair(false, """Azure CLI is installed but authentication failed.

Please run 'az login' in a terminal to authenticate, then try again.

If issues persist, disable 'Use Azure Auth' in settings and provide a PAT.""")
            }
        } else {
            // Using PAT
            if (settings.personalAccessToken.isEmpty()) {
                return Pair(false, "Personal Access Token not configured. Go to Settings → Tools → AI Engineer Micy")
            }
        }
        
        val authHeader = getAuthHeader() ?: return Pair(false, "Failed to get authentication token")
        
        return try {
            val apiUrl = "${settings.organizationUrl}/_apis/projects?api-version=7.0&\$top=1"
            
            val request = Request.Builder()
                .url(apiUrl)
                .header("Authorization", authHeader)
                .header("Accept", "application/json")
                .get()
                .build()
            
            val response = httpClient.newCall(request).execute()
            if (response.isSuccessful) {
                Pair(true, "Connection successful! Connected to ${settings.organizationUrl}")
            } else {
                Pair(false, "API returned ${response.code}: ${response.message}")
            }
        } catch (e: Exception) {
            Pair(false, "Connection failed: ${e.message}")
        }
    }
    
    /**
     * Format comment for ADO markdown
     */
    private fun formatCommentForADO(comment: ReviewComment): String {
        val sb = StringBuilder()
        
        val severityEmoji = when (comment.severity) {
            "critical" -> "🔴"
            "warning" -> "🟡"
            else -> "🔵"
        }
        
        sb.appendLine("$severityEmoji **${comment.severity.uppercase()}** - AI Review Comment")
        sb.appendLine()
        sb.appendLine(comment.comment)
        
        if (!comment.suggestedCode.isNullOrEmpty()) {
            sb.appendLine()
            sb.appendLine("**Suggested Fix:**")
            sb.appendLine("```")
            sb.appendLine(comment.suggestedCode)
            sb.appendLine("```")
        }
        
        if (!comment.sfiPillar.isNullOrEmpty()) {
            sb.appendLine()
            sb.appendLine("**SFI Pillar:** ${comment.sfiPillar}")
        }
        
        if (!comment.sfiPrinciple.isNullOrEmpty()) {
            sb.appendLine("**SFI Principle:** ${comment.sfiPrinciple}")
        }
        
        sb.appendLine()
        sb.appendLine("---")
        sb.appendLine("*Generated by AI Engineer Micy*")
        
        return sb.toString()
    }
    
    /**
     * Compute which lines in the new file were changed compared to the original
     * Uses a simple line-by-line diff algorithm (Myers-like approach simplified)
     * Returns 1-indexed line numbers of added/modified lines in the new content
     */
    private fun computeChangedLines(originalContent: String, newContent: String): List<Int> {
        val changedLines = mutableListOf<Int>()
        
        val oldLines = originalContent.lines()
        val newLines = newContent.lines()
        
        // Use LCS (Longest Common Subsequence) approach to find changed lines
        val oldSet = oldLines.toSet()
        
        // Quick pass: any line in new that doesn't exist in old is definitely changed
        // For lines that exist in both, use position-based heuristic
        val oldLinePositions = mutableMapOf<String, MutableList<Int>>()
        for ((idx, line) in oldLines.withIndex()) {
            oldLinePositions.getOrPut(line) { mutableListOf() }.add(idx)
        }
        
        // Track which old lines are "used" to avoid false positives
        val usedOldPositions = mutableSetOf<Int>()
        
        for ((newIdx, newLine) in newLines.withIndex()) {
            val lineNum = newIdx + 1  // 1-indexed
            
            if (newLine !in oldSet) {
                // Line doesn't exist anywhere in old file - definitely new
                changedLines.add(lineNum)
            } else {
                // Line exists in old file - check if it's in roughly the same position
                val oldPositions = oldLinePositions[newLine] ?: emptyList()
                val availablePos = oldPositions.filter { it !in usedOldPositions }
                
                if (availablePos.isEmpty()) {
                    // All instances of this line are already matched - this is a new occurrence
                    changedLines.add(lineNum)
                } else {
                    // Find closest position to current (allowing some drift)
                    val closestPos = availablePos.minByOrNull { kotlin.math.abs(it - newIdx) } ?: -1
                    val drift = kotlin.math.abs(closestPos - newIdx)
                    
                    // If the line moved significantly, consider it changed (contextually important)
                    if (drift > 5) {
                        changedLines.add(lineNum)
                    }
                    usedOldPositions.add(closestPos)
                }
            }
        }
        
        return changedLines
    }
    
    /**
     * Convert change type int to label
     */
    private fun getChangeTypeLabel(changeType: Int): String {
        return when {
            changeType == 1 -> "add"
            changeType == 2 -> "edit"
            changeType == 16 -> "delete"
            changeType == 8 -> "rename"
            (changeType and 1) != 0 -> "add"
            (changeType and 16) != 0 -> "delete"
            (changeType and 8) != 0 -> "rename"
            (changeType and 2) != 0 -> "edit"
            else -> "edit"
        }
    }
}

/**
 * Parsed Azure DevOps URL components
 */
data class ParsedAdoUrl(
    var organization: String? = null,
    var project: String? = null,
    var repoName: String? = null,
    var pullRequestId: String? = null,
    var workItemId: String? = null
)

/**
 * Work Item data from ADO
 */
data class WorkItemData(
    val id: String,
    val title: String,
    val description: String,
    val reproSteps: String? = null,
    val stackTrace: String? = null,
    val severity: String? = null,
    val areaPath: String? = null,
    val organization: String? = null,
    val project: String? = null
)
