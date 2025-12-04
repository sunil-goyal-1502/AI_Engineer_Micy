package com.micy.services

import com.google.gson.Gson
import com.google.gson.JsonParser
import com.intellij.openapi.components.Service
import com.intellij.openapi.diagnostic.Logger
import com.micy.agents.AgentPrompts
import com.micy.models.FileChange
import com.micy.models.PullRequestData
import com.micy.models.ReviewComment
import com.micy.settings.MicySettings
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.concurrent.TimeUnit

/**
 * Service for AI-powered code analysis using Azure OpenAI
 * Port of VS extension SemanticKernelService.cs with identical functionality and prompts
 */
@Service(Service.Level.APP)
class SemanticKernelService {
    
    private val logger = Logger.getInstance(SemanticKernelService::class.java)
    private val gson = Gson()
    
    // Debug log file for raw LLM output
    private val debugLogFile: File by lazy {
        val userHome = System.getProperty("user.home")
        File(userHome, "micy_llm_debug.log").also { 
            it.parentFile?.mkdirs()
            logger.info("LLM debug log file: ${it.absolutePath}")
        }
    }
    
    private val httpClient = OkHttpClient.Builder()
        .connectTimeout(60, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .build()
    
    companion object {
        private const val DEFAULT_API_VERSION = "2024-02-15-preview"
        
        fun getInstance(): SemanticKernelService {
            return com.intellij.openapi.application.ApplicationManager.getApplication()
                .getService(SemanticKernelService::class.java)
        }
    }
    
    /**
     * Log raw LLM output to debug file - NO TRUNCATION
     */
    private fun logLLMOutput(agentName: String, prompt: String, response: String?) {
        try {
            val timestamp = SimpleDateFormat("yyyy-MM-dd HH:mm:ss").format(Date())
            val logEntry = buildString {
                appendLine("=" .repeat(80))
                appendLine("[$timestamp] AGENT: $agentName")
                appendLine("=" .repeat(80))
                appendLine()
                appendLine("--- FULL PROMPT (${prompt.length} chars) ---")
                appendLine(prompt)
                appendLine()
                appendLine("--- FULL RAW LLM RESPONSE (${response?.length ?: 0} chars) ---")
                appendLine(response ?: "[NULL RESPONSE]")
                appendLine()
                appendLine("--- END OF $agentName ---")
                appendLine()
                appendLine()
            }
            debugLogFile.appendText(logEntry)
            logger.info("Logged LLM output for $agentName (prompt: ${prompt.length} chars, response: ${response?.length ?: 0} chars) to ${debugLogFile.absolutePath}")
        } catch (e: Exception) {
            logger.warn("Failed to log LLM output: ${e.message}")
        }
    }
    
    /**
     * Check if AI is properly configured
     */
    fun isAIAvailable(): Boolean {
        return MicySettings.isAIConfigured()
    }
    
    /**
     * Main chat completion function - routes to appropriate provider
     * No max_tokens limit - let the model return complete responses without truncation
     */
    private fun callChatCompletion(systemPrompt: String, userPrompt: String): String? {
        val settings = MicySettings.getInstance()
        return if (settings.aiProvider == "ANTHROPIC") {
            logger.info("Using Anthropic Claude for completion")
            callAnthropicCompletion(systemPrompt, userPrompt)
        } else {
            logger.info("Using Azure OpenAI for completion")
            callAzureOpenAICompletion(systemPrompt, userPrompt)
        }
    }
    
    /**
     * Call Anthropic Claude API
     * https://docs.anthropic.com/en/api/messages
     */
    private fun callAnthropicCompletion(systemPrompt: String, userPrompt: String): String? {
        val apiKey = MicySettings.getAnthropicKey()
        val settings = MicySettings.getInstance()
        
        if (apiKey.isNullOrEmpty()) {
            logger.warn("Anthropic API key not configured. Set MICY_ANTHROPIC_KEY environment variable.")
            return null
        }
        
        val model = settings.anthropicModel.ifEmpty { "claude-sonnet-4-20250514" }
        val url = "https://api.anthropic.com/v1/messages"
        
        logger.info("Calling Anthropic API with model: $model")
        
        // Anthropic Messages API format
        val requestBody = mapOf(
            "model" to model,
            "max_tokens" to 8192,  // Anthropic requires max_tokens
            "system" to systemPrompt,
            "messages" to listOf(
                mapOf("role" to "user", "content" to userPrompt)
            )
        )
        
        val request = Request.Builder()
            .url(url)
            .header("x-api-key", apiKey)
            .header("anthropic-version", "2023-06-01")
            .header("Content-Type", "application/json")
            .post(gson.toJson(requestBody).toRequestBody("application/json".toMediaType()))
            .build()
        
        return try {
            logger.info("Sending request to Anthropic API...")
            val response = httpClient.newCall(request).execute()
            val responseBody = response.body?.string()
            
            if (!response.isSuccessful) {
                logger.warn("Anthropic call failed: ${response.code} ${response.message}")
                logger.warn("Response body: $responseBody")
                return null
            }
            
            logger.info("Anthropic API response received (${responseBody?.length ?: 0} chars)")
            
            val json = JsonParser.parseString(responseBody).asJsonObject
            val content = json.getAsJsonArray("content")
            if (content != null && content.size() > 0) {
                val textBlock = content[0].asJsonObject
                val text = textBlock.get("text")?.asString
                logger.info("Extracted text from Anthropic response (${text?.length ?: 0} chars)")
                text
            } else {
                logger.warn("No content in Anthropic response")
                null
            }
        } catch (e: Exception) {
            logger.error("Anthropic call error: ${e.message}", e)
            null
        }
    }
    
    /**
     * Call Azure OpenAI chat completion API
     * No max_tokens limit - let the model return complete responses without truncation
     */
    private fun callAzureOpenAICompletion(systemPrompt: String, userPrompt: String): String? {
        val settings = MicySettings.getInstance()
        val apiKey = MicySettings.getAzureOpenAIKey()
        
        if (apiKey.isNullOrEmpty()) {
            logger.warn("Azure OpenAI API key not configured")
            return null
        }
        
        val endpoint = settings.azureOpenAIEndpoint.trimEnd('/')
        val deployment = settings.azureOpenAIDeployment
        val apiVersion = settings.azureOpenAIApiVersion.ifEmpty { DEFAULT_API_VERSION }
        
        val url = "$endpoint/openai/deployments/$deployment/chat/completions?api-version=$apiVersion"
        
        // No max_tokens - let Azure OpenAI return complete responses without truncation
        val requestBody = mapOf(
            "messages" to listOf(
                mapOf("role" to "system", "content" to systemPrompt),
                mapOf("role" to "user", "content" to userPrompt)
            ),
            "temperature" to 0.3
        )
        
        val request = Request.Builder()
            .url(url)
            .header("api-key", apiKey)
            .header("Content-Type", "application/json")
            .post(gson.toJson(requestBody).toRequestBody("application/json".toMediaType()))
            .build()
        
        return try {
            val response = httpClient.newCall(request).execute()
            if (!response.isSuccessful) {
                logger.warn("Azure OpenAI call failed: ${response.code} ${response.message}")
                return null
            }
            
            val json = JsonParser.parseString(response.body?.string()).asJsonObject
            val choices = json.getAsJsonArray("choices")
            if (choices.size() > 0) {
                choices[0].asJsonObject
                    .getAsJsonObject("message")
                    ?.get("content")?.asString
            } else null
        } catch (e: Exception) {
            logger.error("Azure OpenAI call error: ${e.message}", e)
            null
        }
    }
    
    /**
     * Call Azure OpenAI chat completion API with streaming (SSE)
     * Streams content character-by-character like VS Code Copilot API
     */
    private fun callChatCompletionStreaming(
        systemPrompt: String, 
        userPrompt: String,
        onChunk: (String) -> Unit
    ): String? {
        val settings = MicySettings.getInstance()
        val apiKey = MicySettings.getAzureOpenAIKey()
        
        if (apiKey.isNullOrEmpty()) {
            logger.warn("Azure OpenAI API key not configured")
            return null
        }
        
        val endpoint = settings.azureOpenAIEndpoint.trimEnd('/')
        val deployment = settings.azureOpenAIDeployment
        val apiVersion = settings.azureOpenAIApiVersion.ifEmpty { DEFAULT_API_VERSION }
        
        val url = "$endpoint/openai/deployments/$deployment/chat/completions?api-version=$apiVersion"
        
        // Enable streaming with stream: true
        val requestBody = mapOf(
            "messages" to listOf(
                mapOf("role" to "system", "content" to systemPrompt),
                mapOf("role" to "user", "content" to userPrompt)
            ),
            "temperature" to 0.3,
            "stream" to true
        )
        
        val request = Request.Builder()
            .url(url)
            .header("api-key", apiKey)
            .header("Content-Type", "application/json")
            .header("Accept", "text/event-stream")
            .post(gson.toJson(requestBody).toRequestBody("application/json".toMediaType()))
            .build()
        
        val fullResponse = StringBuilder()
        
        return try {
            val response = httpClient.newCall(request).execute()
            if (!response.isSuccessful) {
                logger.warn("Azure OpenAI streaming call failed: ${response.code} ${response.message}")
                return null
            }
            
            // Parse SSE (Server-Sent Events) stream
            val reader = response.body?.source()?.inputStream()?.bufferedReader()
            reader?.useLines { lines ->
                for (line in lines) {
                    if (line.startsWith("data: ")) {
                        val data = line.removePrefix("data: ").trim()
                        if (data == "[DONE]") break
                        
                        try {
                            val json = JsonParser.parseString(data).asJsonObject
                            val choices = json.getAsJsonArray("choices")
                            if (choices != null && choices.size() > 0) {
                                val delta = choices[0].asJsonObject.getAsJsonObject("delta")
                                val content = delta?.get("content")?.asString
                                if (!content.isNullOrEmpty()) {
                                    fullResponse.append(content)
                                    onChunk(content)
                                }
                            }
                        } catch (e: Exception) {
                            // Skip malformed JSON chunks
                        }
                    }
                }
            }
            
            fullResponse.toString().ifEmpty { null }
        } catch (e: Exception) {
            logger.error("Azure OpenAI streaming call error: ${e.message}", e)
            null
        }
    }
    
    /**
     * Call Azure OpenAI with streaming, filtering out REVIEW_DATA blocks
     * Shows clean output while still collecting full response for parsing
     */
    private fun callChatCompletionStreamingFiltered(
        systemPrompt: String, 
        userPrompt: String,
        onDisplayChunk: (String) -> Unit
    ): String? {
        val settings = MicySettings.getInstance()
        val apiKey = MicySettings.getAzureOpenAIKey()
        
        if (apiKey.isNullOrEmpty()) {
            logger.warn("Azure OpenAI API key not configured")
            return null
        }
        
        val endpoint = settings.azureOpenAIEndpoint.trimEnd('/')
        val deployment = settings.azureOpenAIDeployment
        val apiVersion = settings.azureOpenAIApiVersion.ifEmpty { DEFAULT_API_VERSION }
        
        val url = "$endpoint/openai/deployments/$deployment/chat/completions?api-version=$apiVersion"
        
        val requestBody = mapOf(
            "messages" to listOf(
                mapOf("role" to "system", "content" to systemPrompt),
                mapOf("role" to "user", "content" to userPrompt)
            ),
            "temperature" to 0.3,
            "stream" to true
        )
        
        val request = Request.Builder()
            .url(url)
            .header("api-key", apiKey)
            .header("Content-Type", "application/json")
            .header("Accept", "text/event-stream")
            .post(gson.toJson(requestBody).toRequestBody("application/json".toMediaType()))
            .build()
        
        val fullResponse = StringBuilder()
        
        return try {
            val response = httpClient.newCall(request).execute()
            if (!response.isSuccessful) {
                logger.warn("Azure OpenAI streaming call failed: ${response.code} ${response.message}")
                return null
            }
            
            val reader = response.body?.source()?.inputStream()?.bufferedReader()
            reader?.useLines { lines ->
                for (line in lines) {
                    if (line.startsWith("data: ")) {
                        val data = line.removePrefix("data: ").trim()
                        if (data == "[DONE]") break
                        
                        try {
                            val json = JsonParser.parseString(data).asJsonObject
                            val choices = json.getAsJsonArray("choices")
                            if (choices != null && choices.size() > 0) {
                                val delta = choices[0].asJsonObject.getAsJsonObject("delta")
                                val content = delta?.get("content")?.asString
                                if (!content.isNullOrEmpty()) {
                                    fullResponse.append(content)
                                    // Stream chunk directly - don't buffer
                                    onDisplayChunk(content)
                                }
                            }
                        } catch (e: Exception) {
                            // Skip malformed JSON chunks
                        }
                    }
                }
            }
            
            // Return full response - the filtering of REVIEW_DATA will happen in markdown rendering
            fullResponse.toString().ifEmpty { null }
        } catch (e: Exception) {
            logger.error("Azure OpenAI filtered streaming call error: ${e.message}", e)
            null
        }
    }
    
    /**
     * Test AI connection
     */
    fun testAIConnection(): Boolean {
        val result = callChatCompletion(
            "You are a helpful assistant.",
            "Say 'Hello from Micy!' in exactly those words."
        )
        return result?.contains("Hello from Micy") == true
    }
    
    /**
     * Perform comprehensive multi-agent code review with streaming output
     * MATCHES VS CODE EXTENSION skOrchestrator.ts executeCodeReview EXACTLY
     * 
     * Key differences from old approach:
     * - Runs each agent type across ALL files (not all agents per file)
     * - Shows clear step progression with headers
     * - Streams output immediately as each agent completes
     * - Matches exact visual output of VS Code extension
     */
    fun reviewCodeWithStreaming(
        pr: PullRequestData,
        onProgress: ((String) -> Unit)? = null,
        onStreamMarkdown: ((String) -> Unit)? = null
    ): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        val settings = MicySettings.getInstance()
        
        onProgress?.invoke("🔍 Starting multi-agent code review...")
        onStreamMarkdown?.invoke("### ⏳ Review Progress\n\n")
        
        // Step 1: PR Score Card
        onProgress?.invoke("📊 Step 1/6: Analyzing PR quality metrics...")
        onStreamMarkdown?.invoke("- [🔄] Analyzing PR quality metrics...\n")
        try {
            val scoreCard = generatePRScoreCard(pr)
            onStreamMarkdown?.invoke("- [✅] PR Score Card generated\n")
            onStreamMarkdown?.invoke(scoreCard)
        } catch (e: Exception) {
            logger.warn("Score card failed: ${e.message}")
            onStreamMarkdown?.invoke("- [⚠️] PR Score Card skipped\n")
        }
        
        // Step 2: PR Summary (with streaming)
        onProgress?.invoke("📝 Step 2/6: Understanding PR intent...")
        onStreamMarkdown?.invoke("- [🔄] Generating PR summary...\n")
        try {
            generatePRSummaryStreaming(pr, onStreamMarkdown)
            onStreamMarkdown?.invoke("\n")
        } catch (e: Exception) {
            logger.warn("Summary failed: ${e.message}")
            onStreamMarkdown?.invoke("- [⚠️] PR Summary skipped\n")
        }
        
        // Step 3: Call Flow Diagram (with streaming)
        onProgress?.invoke("📈 Step 3/6: Analyzing code interactions...")
        onStreamMarkdown?.invoke("- [🔄] Creating call flow diagram...\n")
        try {
            generateCallFlowDiagramStreaming(pr, onStreamMarkdown)
            onStreamMarkdown?.invoke("\n")
        } catch (e: Exception) {
            logger.warn("Call flow failed: ${e.message}")
            onStreamMarkdown?.invoke("- [⚠️] Call flow diagram skipped\n")
        }
        
        // Prepare files for review (include all files with content for comprehensive review)
        val filesToReview = pr.files.filter { !it.content.isNullOrEmpty() }
        
        onStreamMarkdown?.invoke("- [🔄] Running SK multi-agent code analysis...\n\n")
        onStreamMarkdown?.invoke("---\n\n")
        
        // SK Multi-Agent Review Header (matches VS Code exactly)
        onStreamMarkdown?.invoke("## 🤖 SK Multi-Agent Code Review\n\n")
        onStreamMarkdown?.invoke("*Orchestrating specialized agents for comprehensive PR analysis*\n\n")
        
        // Step 4: Bugs & Code Quality Agent (ALL files in ONE call - matches VS Code)
        if (settings.enableBugsAgent) {
            onProgress?.invoke("🐛 Step 4/6: Analyzing bugs and code quality...")
            onStreamMarkdown?.invoke("---\n\n")
            onStreamMarkdown?.invoke("## 🐛 Step 1/4: Bugs & Code Quality Review\n\n")
            onStreamMarkdown?.invoke("> **Agent:** Bugs & Quality Reviewer\n\n")
            
            // Show files being reviewed
            onStreamMarkdown?.invoke("**Files under review:**\n")
            for (file in filesToReview) {
                onStreamMarkdown?.invoke("- 📄 `${file.path}`\n")
            }
            onStreamMarkdown?.invoke("\n")
            
            // Run agent on ALL files together (not per-file loop)
            val bugsComments = runBugsAndQualityAgentAllFiles(filesToReview, pr.title, onStreamMarkdown)
            comments.addAll(bugsComments)
            
            if (comments.none { it.category.contains("Bug") || it.category.contains("Quality") }) {
                onStreamMarkdown?.invoke("\n✅ No bugs or quality issues found.\n\n")
            }
        }
        
        // Step 5: Security Agent with SFI mapping (ALL files in ONE call)
        val securityStartCount = comments.size
        if (settings.enableSecurityAgent) {
            onProgress?.invoke("🔒 Step 5/6: Security review with SFI mapping...")
            onStreamMarkdown?.invoke("---\n\n")
            onStreamMarkdown?.invoke("## 🔒 Step 2/4: Security Review (SFI Mapped)\n\n")
            onStreamMarkdown?.invoke("> **Agent:** Security Reviewer\n\n")
            
            // Show files being reviewed
            onStreamMarkdown?.invoke("**Files under review:**\n")
            for (file in filesToReview) {
                onStreamMarkdown?.invoke("- 📄 `${file.path}`\n")
            }
            onStreamMarkdown?.invoke("\n")
            
            // Run agent on ALL files together
            val securityComments = runSecurityAgentAllFiles(filesToReview, pr.title, onStreamMarkdown)
            comments.addAll(securityComments)
            
            if (comments.size == securityStartCount) {
                onStreamMarkdown?.invoke("\n✅ No security issues found.\n\n")
            }
        }
        
        // Step 6: DRY Agent (ALL files in ONE call - important for cross-file duplicates)
        val dryStartCount = comments.size
        if (settings.enableDRYAgent) {
            onProgress?.invoke("🔄 Step 6/6: Detecting code duplicates...")
            onStreamMarkdown?.invoke("---\n\n")
            onStreamMarkdown?.invoke("## 🔄 Step 3/4: Duplicate Code Detection\n\n")
            onStreamMarkdown?.invoke("> **Agent:** DRY Analyzer\n\n")
            
            // Show files being reviewed
            onStreamMarkdown?.invoke("**Files under review:**\n")
            for (file in filesToReview) {
                onStreamMarkdown?.invoke("- 📄 `${file.path}`\n")
            }
            onStreamMarkdown?.invoke("\n")
            
            // Run agent on ALL files together
            val dryComments = runDRYAgentAllFiles(filesToReview, pr.title, onStreamMarkdown)
            comments.addAll(dryComments)
            
            if (comments.size == dryStartCount) {
                onStreamMarkdown?.invoke("\n✅ No duplicates found.\n\n")
            }
        }
        
        // Step 7: Testing Agent (non-test files only)
        val testStartCount = comments.size
        if (settings.enableTestingAgent) {
            onProgress?.invoke("🧪 Generating unit test suggestions...")
            onStreamMarkdown?.invoke("---\n\n")
            onStreamMarkdown?.invoke("## 🧪 Step 4/4: Unit Test Suggestions\n\n")
            onStreamMarkdown?.invoke("> **Agent:** Test Generator\n\n")
            
            // Filter to non-test files only (matches VS Code)
            val nonTestFiles = filesToReview.filter { file ->
                !file.path.contains(".test.") && 
                !file.path.contains(".spec.") && 
                !file.path.contains("__tests__") &&
                !file.path.contains("Test.") &&
                !file.path.contains("Tests/")
            }.take(3)
            
            if (nonTestFiles.isNotEmpty()) {
                // Show files being reviewed
                onStreamMarkdown?.invoke("**Files under review:**\n")
                for (file in nonTestFiles) {
                    onStreamMarkdown?.invoke("- 📄 `${file.path}`\n")
                }
                onStreamMarkdown?.invoke("\n")
                
                // Run agent on ALL files together
                val testComments = runTestingAgentAllFiles(nonTestFiles, pr.title, onStreamMarkdown)
                comments.addAll(testComments)
                
                if (comments.size == testStartCount) {
                    onStreamMarkdown?.invoke("\n✅ No test suggestions.\n\n")
                }
            } else {
                onStreamMarkdown?.invoke("*All files are test files - no additional tests needed*\n\n")
            }
        }
        
        // Final Summary
        onProgress?.invoke("✅ Review complete!")
        onStreamMarkdown?.invoke("\n---\n")
        
        val criticalCount = comments.count { it.severity == "critical" }
        val warningCount = comments.count { it.severity == "warning" }
        val suggestionCount = comments.count { it.severity == "suggestion" }
        
        onStreamMarkdown?.invoke("""
            
## 📊 Review Summary

| Severity | Count |
|----------|-------|
| 🔴 Critical | $criticalCount |
| 🟡 Warning | $warningCount |
| 🔵 Suggestion | $suggestionCount |
| **Total** | **${comments.size}** |

---
*Generated by AI Engineer Micy*
        """.trimIndent())
        
        logger.info("Review complete: ${comments.size} issues found")
        return comments
    }
    
    /**
     * Stream a single review comment as markdown
     */
    private fun streamReviewComment(onStreamMarkdown: ((String) -> Unit)?, comment: ReviewComment) {
        if (onStreamMarkdown == null) return
        
        val severityIcon = when (comment.severity) {
            "critical" -> "🔴"
            "warning" -> "🟡"
            else -> "🔵"
        }
        val severityLabel = when (comment.severity) {
            "critical" -> "Critical"
            "warning" -> "Warning"
            else -> "Suggestion"
        }
        
        val sb = StringBuilder()
        sb.appendLine("#### $severityIcon $severityLabel: ${comment.category}")
        sb.appendLine()
        sb.appendLine("**Line ${comment.line}**")
        sb.appendLine()
        
        // SFI info if present
        if (!comment.sfiPillar.isNullOrEmpty() && comment.sfiPillar != "NONE") {
            sb.appendLine("🔒 **SFI:** ${comment.sfiPillar} | ${comment.sfiPrinciple}")
            sb.appendLine()
        }
        
        sb.appendLine(comment.comment)
        sb.appendLine()
        
        // Suggested code
        if (!comment.suggestedCode.isNullOrEmpty() && comment.suggestedCode != "NONE") {
            sb.appendLine("**💡 Suggested Fix:**")
            sb.appendLine("```")
            sb.appendLine(comment.suggestedCode)
            sb.appendLine("```")
            sb.appendLine()
        }
        
        sb.appendLine("---")
        sb.appendLine()
        
        onStreamMarkdown(sb.toString())
    }
    
    /**
     * Generate PR Score Card - MATCHES VS CODE EXTENSION EXACTLY
     * Uses AI to analyze quality across multiple dimensions
     */
    private fun generatePRScoreCard(pr: PullRequestData): String {
        if (!isAIAvailable() || pr.files.isEmpty()) {
            return generateBasicScoreCard(pr)
        }
        
        try {
            // Build context for the AI - same as VS Code
            val filesWithContent = pr.files.filter { !it.content.isNullOrEmpty() }
            
            val filesContext = filesWithContent.take(15).joinToString("\n") { file ->
                val truncatedContent = file.content?.lines()?.take(150)?.joinToString("\n") ?: ""
                "\n### File: ${file.path} (${file.changeType})\n```\n$truncatedContent\n```\n"
            }
            
            // EXACT prompt from VS Code extension
            val scorePrompt = """You are an expert code quality analyst. Analyze this Pull Request and provide quality scores.

## Pull Request Information
- **Title**: ${pr.title}
- **Description**: ${pr.description ?: "No description provided"}

## Files Changed
${filesContext.ifEmpty { "No file contents available" }}

## Your Task
Analyze the code and provide scores for each category. Each score MUST be from 1 to 5 where:
- 5 = Excellent (no issues found)
- 4 = Good (minor issues)
- 3 = Acceptable (some issues that should be addressed)
- 2 = Needs Improvement (significant issues)
- 1 = Poor (critical issues that must be fixed)

Provide your response in EXACTLY this format (replace X with actual scores 1-5):

SCORES_START
UNIT_TEST_COVERAGE: X
SECURITY_ISSUES: X
PERFORMANCE_ISSUES: X
ERROR_HANDLING: X
CODE_DUPLICACY: X
LOGICAL_ERRORS: X
CODE_MODULARITY: X
OVERALL_SCORE: X
SCORES_END

BRIEF_ANALYSIS_START
[2-3 sentences summarizing the main quality observations]
BRIEF_ANALYSIS_END

Scoring Guidelines:
1. **Unit Test Coverage**: Are there tests? Do they cover edge cases? (5=comprehensive tests, 1=no tests)
2. **Security Issues**: Any vulnerabilities, exposed secrets, injection risks? (5=no issues, 1=critical vulnerabilities)
3. **Performance Issues**: Any N+1 queries, memory leaks, inefficient algorithms? (5=optimized, 1=severe performance problems)
4. **Error Handling**: Proper try-catch, null checks, error propagation? (5=robust handling, 1=no error handling)
5. **Code Duplicacy**: DRY principle followed? (5=no duplication, 1=significant copy-paste)
6. **Logical/Syntax Errors**: Any bugs, incorrect logic, typos? (5=no errors, 1=critical bugs)
7. **Code Modularity**: Well-structured, single responsibility, reusable? (5=highly modular, 1=monolithic/tangled)
8. **Overall Score**: Weighted average considering all factors

Be strict but fair in your scoring."""

            val result = callChatCompletion("You are an expert code quality analyst.", scorePrompt)
            
            // LOG RAW LLM OUTPUT FOR DEBUGGING
            logLLMOutput("PR Score Card", scorePrompt, result)
            
            if (result != null) {
                return parseAndRenderScoreCard(result)
            }
        } catch (e: Exception) {
            logger.warn("AI score card failed: ${e.message}")
        }
        
        return generateBasicScoreCard(pr)
    }
    
    /**
     * Parse AI response and render score card - MATCHES VS CODE EXTENSION
     */
    private fun parseAndRenderScoreCard(aiResponse: String): String {
        val scoresMatch = Regex("SCORES_START\\s*([\\s\\S]*?)\\s*SCORES_END").find(aiResponse)
        val analysisMatch = Regex("BRIEF_ANALYSIS_START\\s*([\\s\\S]*?)\\s*BRIEF_ANALYSIS_END").find(aiResponse)
        
        if (scoresMatch == null) {
            return "## 📊 PR Score Card\n\n*Could not generate score card.*\n\n"
        }
        
        val scoresText = scoresMatch.groupValues[1]
        
        fun getScore(key: String): Int {
            val match = Regex("$key:\\s*(\\d)").find(scoresText)
            return match?.groupValues?.get(1)?.toIntOrNull() ?: 0
        }
        
        val scores = mapOf(
            "unitTest" to getScore("UNIT_TEST_COVERAGE"),
            "security" to getScore("SECURITY_ISSUES"),
            "performance" to getScore("PERFORMANCE_ISSUES"),
            "errorHandling" to getScore("ERROR_HANDLING"),
            "duplicacy" to getScore("CODE_DUPLICACY"),
            "logical" to getScore("LOGICAL_ERRORS"),
            "modularity" to getScore("CODE_MODULARITY"),
            "overall" to getScore("OVERALL_SCORE")
        )
        
        fun renderScore(score: Int): String {
            val filled = "█".repeat(score)
            val empty = "░".repeat(5 - score)
            val emoji = when {
                score >= 4 -> "✅"
                score >= 3 -> "⚠️"
                else -> "❌"
            }
            return "$emoji $filled$empty **$score/5**"
        }
        
        fun getScoreLabel(score: Int): String = when {
            score >= 4 -> "(Good)"
            score >= 3 -> "(Acceptable)"
            score >= 2 -> "(Needs Work)"
            else -> "(Critical)"
        }
        
        val overallEmoji = when {
            scores["overall"]!! >= 4 -> "🟢"
            scores["overall"]!! >= 3 -> "🟡"
            else -> "🔴"
        }
        
        val sb = StringBuilder()
        sb.appendLine("## 📊 PR Quality Score Card")
        sb.appendLine()
        sb.appendLine("### Overall Score: $overallEmoji **${scores["overall"]}/5** ${getScoreLabel(scores["overall"]!!)}")
        sb.appendLine()
        sb.appendLine("| Category | Score | Rating |")
        sb.appendLine("|----------|-------|--------|")
        sb.appendLine("| 🧪 Unit Test Coverage | ${renderScore(scores["unitTest"]!!)} | ${getScoreLabel(scores["unitTest"]!!)} |")
        sb.appendLine("| 🔒 Security Issues | ${renderScore(scores["security"]!!)} | ${getScoreLabel(scores["security"]!!)} |")
        sb.appendLine("| ⚡ Performance Issues | ${renderScore(scores["performance"]!!)} | ${getScoreLabel(scores["performance"]!!)} |")
        sb.appendLine("| 🛡️ Error Handling | ${renderScore(scores["errorHandling"]!!)} | ${getScoreLabel(scores["errorHandling"]!!)} |")
        sb.appendLine("| 🔄 Code Duplicacy | ${renderScore(scores["duplicacy"]!!)} | ${getScoreLabel(scores["duplicacy"]!!)} |")
        sb.appendLine("| 🐛 Logical/Syntax Errors | ${renderScore(scores["logical"]!!)} | ${getScoreLabel(scores["logical"]!!)} |")
        sb.appendLine("| 📦 Code Modularity | ${renderScore(scores["modularity"]!!)} | ${getScoreLabel(scores["modularity"]!!)} |")
        
        // Brief analysis
        if (analysisMatch != null) {
            sb.appendLine()
            sb.appendLine("**Quick Summary:** ${analysisMatch.groupValues[1].trim()}")
        }
        
        sb.appendLine()
        sb.appendLine("---")
        sb.appendLine()
        
        return sb.toString()
    }
    
    /**
     * Fallback basic score card (no AI)
     */
    private fun generateBasicScoreCard(pr: PullRequestData): String {
        val fileCount = pr.files.size
        val totalLines = pr.files.sumOf { it.content?.lines()?.size ?: 0 }
        
        val sizeScore = when {
            fileCount <= 5 -> "🟢 Small"
            fileCount <= 15 -> "🟡 Medium"
            else -> "🔴 Large"
        }
        
        val complexityScore = when {
            totalLines <= 200 -> "🟢 Low"
            totalLines <= 500 -> "🟡 Medium"
            else -> "🔴 High"
        }
        
        val testFiles = pr.files.count { 
            it.path.contains(".test.") || it.path.contains(".spec.") || it.path.contains("Test")
        }
        
        return """
## 📊 PR Score Card

| Metric | Value | Score |
|--------|-------|-------|
| Files Changed | $fileCount | $sizeScore |
| Lines Modified | $totalLines | $complexityScore |
| Test Files | $testFiles | - |

*Note: Enable AI for detailed quality scoring across multiple dimensions.*

        """.trimIndent() + "\n"
    }
    
    /**
     * Generate PR Summary
     */
    private fun generatePRSummary(pr: PullRequestData): String {
        val sb = StringBuilder()
        sb.appendLine("## 📝 PR Summary")
        sb.appendLine()
        sb.appendLine("**Title:** ${pr.title}")
        sb.appendLine()
        sb.appendLine("**Files Changed:**")
        
        for (file in pr.files.take(10)) {
            sb.appendLine("- `${file.path}` (${file.changeType})")
        }
        
        if (pr.files.size > 10) {
            sb.appendLine("- ... and ${pr.files.size - 10} more files")
        }
        sb.appendLine()
        
        // Try AI summary
        if (isAIAvailable() && pr.files.isNotEmpty()) {
            try {
                val filesContext = pr.files.take(5).joinToString("\n\n") { file ->
                    "### ${file.path} (${file.changeType})\n```\n${file.content?.take(1000) ?: ""}\n```"
                }
                
                val prompt = """
You are an experienced software engineer reviewing a Pull Request.

## PR Title: ${pr.title}
## Files Changed: ${pr.files.size}

### Sample Code Changes:
$filesContext

## YOUR TASK:
Provide a comprehensive yet concise summary covering:

1. **What this PR does** (2-3 sentences explaining the main purpose)
2. **Key Changes** (bullet list of 3-5 main changes)
3. **Impact Assessment** (what parts of the system are affected)
4. **Potential Risks** (if any obvious risks or concerns)

Format your response in clear markdown.
                """.trimIndent()
                
                val result = callChatCompletion("You are an experienced code reviewer.", prompt)
                
                // LOG RAW LLM OUTPUT FOR DEBUGGING
                logLLMOutput("PR Summary", prompt, result)
                
                if (result != null) {
                    sb.appendLine("### 🤖 AI-Generated Summary")
                    sb.appendLine()
                    sb.appendLine(result)
                    sb.appendLine()
                }
            } catch (e: Exception) {
                logger.warn("AI summary failed: ${e.message}")
            }
        }
        
        return sb.toString()
    }
    
    /**
     * Generate Call Flow Diagram - MATCHES VS CODE EXTENSION EXACTLY
     * Creates ASCII and Mermaid diagrams showing component interactions
     */
    private fun generateCallFlowDiagram(pr: PullRequestData): String {
        val sb = StringBuilder()
        sb.appendLine("## 📈 Call Flow Diagram")
        sb.appendLine()
        
        // Only generate if we have multiple files with content - same as VS Code
        val filesWithContent = pr.files.filter { !it.content.isNullOrEmpty() }
        
        if (filesWithContent.size < 2) {
            sb.appendLine("*Need at least 2 files with content to show meaningful interactions.*")
            return sb.toString()
        }
        
        if (!isAIAvailable()) {
            sb.appendLine("*Call flow diagram requires AI to be enabled.*")
            return sb.toString()
        }
        
        try {
            logger.info("  🤖 Generating call flow diagram...")
            
            // Build context with change type information - EXACTLY like VS Code
            var filesContext = ""
            for (file in filesWithContent) {
                val changeLabel = when (file.changeType) {
                    "add" -> "🆕 ADDED"
                    "edit" -> "✏️ MODIFIED"
                    "delete" -> "🗑️ DELETED"
                    else -> "📄 CHANGED"
                }
                filesContext += "\n### File: ${file.path} [$changeLabel]\n```\n${file.content}\n```\n"
            }
            
            // Create lists by change type
            val addedFiles = filesWithContent.filter { it.changeType == "add" }.map { it.path }
            val modifiedFiles = filesWithContent.filter { it.changeType == "edit" }.map { it.path }
            
            // EXACT prompt from VS Code extension (chatParticipant.ts)
            val flowPrompt = """You are analyzing code files from a Pull Request to create BOTH an ASCII diagram AND a Mermaid diagram.

## Files in this PR:
$filesContext

## Change Summary:
- **NEW FILES (Added in this PR)**: ${if (addedFiles.isNotEmpty()) addedFiles.joinToString(", ") else "None"}
- **MODIFIED FILES**: ${if (modifiedFiles.isNotEmpty()) modifiedFiles.joinToString(", ") else "None"}

## Your Task:
Analyze how these files interact with each other. Look for:
- Function/method calls between files
- Class inheritance and implementations  
- Import/export relationships
- API endpoint calls
- Event handlers and callbacks
- Data flow between components

**CRITICAL: You MUST visually highlight/distinguish files that are NEW or MODIFIED in this PR!**

If there are NO meaningful interactions between files (e.g., all independent utility files), respond with exactly: NO_FLOW_DIAGRAM

Otherwise, provide BOTH diagrams in the following format:

### ASCII DIAGRAM:
```
[Your ASCII art diagram with highlighted PR changes]
```

ASCII diagram requirements:
- Use ONLY basic ASCII characters that render correctly everywhere:
  - Boxes: + - | (plus, minus, pipe)
  - Corners: + (use plus for all corners)
  - Arrows: --> <-- | v ^ (use text arrows)
- DO NOT use Unicode box-drawing characters (no ┌ ┐ └ ┘ │ ─ ═ ║ etc.)
- Label connections with what's being called/passed
- Maximum width of 70 characters
- **HIGHLIGHT NEW/MODIFIED FILES** using these patterns:
  - NEW files: Use [NEW] label and surround with * asterisks *
  - MODIFIED files: Use [MOD] label and surround with # hash #

Example ASCII format (use exactly this style):
```
+------------------+
|   existing.ts    |
+--------+---------+
         |
         v
*+==================+*
*|  newFile.ts      |*  <-- [NEW]
*+========+=========+*
          |
          v
#+------------------+#
#|  modified.ts     |#  <-- [MOD]
#+------------------+#
```

Another example with method calls:
```
+-------------------+       +-------------------+
|   Controller.cs   |       |   Service.cs      |
+-------------------+       +-------------------+
         |                           ^
         |  ProcessRequest()         |
         +-------------------------->+
                                     |
                      GetData()      |
         +<--------------------------+
         |
         v
*+-------------------+*
*|   NewRepo.cs      |*  [NEW]
*+-------------------+*
```

### MERMAID DIAGRAM:
```mermaid
[Your Mermaid flowchart with styled PR changes]
```

Mermaid diagram requirements:
- Use flowchart TD (top-down) or LR (left-right)
- Use descriptive node IDs
- Label edges with method/function names
- Use subgraphs for logical groupings
- **MUST USE STYLES TO HIGHLIGHT PR CHANGES:**
  - NEW files: Use green fill - style nodeId fill:#2ecc71,stroke:#27ae60,stroke-width:3px
  - MODIFIED files: Use yellow/orange fill - style nodeId fill:#f39c12,stroke:#e67e22,stroke-width:3px
  - Existing files: Default style (no special styling)
- Add a legend subgraph explaining the colors

Example Mermaid with highlighting:
```mermaid
flowchart TD
    subgraph Legend
        L1[New File]
        L2[Modified]
        L3[Existing]
    end
    
    subgraph App["Application"]
        A[existing.ts]
        B[newFile.ts]
        C[modified.ts]
    end
    
    A -->|calls| B
    B -->|uses| C
    
    style B fill:#2ecc71,stroke:#27ae60,stroke-width:3px
    style C fill:#f39c12,stroke:#e67e22,stroke-width:3px
    style L1 fill:#2ecc71,stroke:#27ae60,stroke-width:2px
    style L2 fill:#f39c12,stroke:#e67e22,stroke-width:2px
```

Now analyze the PR files and generate both diagrams with proper highlighting of changes:"""
            
            val result = callChatCompletion("You are a software architect analyzing code structure.", flowPrompt)
            
            // LOG RAW LLM OUTPUT FOR DEBUGGING - FULL PROMPT
            logLLMOutput("Call Flow Diagram", flowPrompt, result)
            
            if (result != null) {
                // Check if AI determined there's no meaningful flow
                if (result.contains("NO_FLOW_DIAGRAM")) {
                    sb.appendLine("*No meaningful call flow detected between files.*")
                    return sb.toString()
                }
                
                sb.appendLine(result)
                sb.appendLine()
                logger.info("  ✅ Call flow diagram generated")
            } else {
                sb.appendLine("*Call flow diagram generation failed*")
            }
        } catch (e: Exception) {
            logger.warn("Call flow generation failed: ${e.message}")
            sb.appendLine("*Call flow diagram generation failed*")
        }
        
        return sb.toString()
    }
    
    /**
     * Generate PR Summary - NON-STREAMING for reliable output
     */
    private fun generatePRSummaryStreaming(pr: PullRequestData, onStreamMarkdown: ((String) -> Unit)?) {
        onStreamMarkdown?.invoke("## 📝 PR Summary\n\n")
        onStreamMarkdown?.invoke("**Title:** ${pr.title}\n\n")
        onStreamMarkdown?.invoke("**Files Changed:**\n")
        
        for (file in pr.files) {
            onStreamMarkdown?.invoke("- `${file.path}` (${file.changeType})\n")
        }
        onStreamMarkdown?.invoke("\n")
        
        // AI summary - NON-STREAMING
        if (isAIAvailable() && pr.files.isNotEmpty()) {
            try {
                val filesContext = pr.files.take(5).joinToString("\n\n") { file ->
                    "### ${file.path} (${file.changeType})\n```\n${file.content?.take(1000) ?: ""}\n```"
                }
                
                val prompt = """
You are an experienced software engineer reviewing a Pull Request.

## PR Title: ${pr.title}
## Files Changed: ${pr.files.size}

### Sample Code Changes:
$filesContext

## YOUR TASK:
Provide a comprehensive yet concise summary covering:

1. **What this PR does** (2-3 sentences explaining the main purpose)
2. **Key Changes** (bullet list of 3-5 main changes)
3. **Impact Assessment** (what parts of the system are affected)
4. **Potential Risks** (if any obvious risks or concerns)

Format your response in clear markdown.
                """.trimIndent()
                
                onStreamMarkdown?.invoke("### 🤖 AI-Generated Summary\n\n")
                onStreamMarkdown?.invoke("*Generating summary...*\n\n")
                
                // NON-STREAMING: Get complete response
                val result = callChatCompletion("You are an experienced code reviewer.", prompt)
                
                if (!result.isNullOrEmpty()) {
                    onStreamMarkdown?.invoke(result)
                }
                
                onStreamMarkdown?.invoke("\n\n")
            } catch (e: Exception) {
                logger.warn("AI summary failed: ${e.message}")
            }
        }
    }
    
    /**
     * Generate Call Flow Diagram - non-streaming to render only when complete
     * Diagrams (ASCII and Mermaid) should render all at once, not character by character
     */
    private fun generateCallFlowDiagramStreaming(pr: PullRequestData, onStreamMarkdown: ((String) -> Unit)?) {
        onStreamMarkdown?.invoke("## 📈 Call Flow Diagram\n\n")
        
        // Only generate if we have multiple files with content
        val filesWithContent = pr.files.filter { !it.content.isNullOrEmpty() }
        
        if (filesWithContent.size < 2) {
            onStreamMarkdown?.invoke("*Need at least 2 files with content to show meaningful interactions.*\n")
            return
        }
        
        if (!isAIAvailable()) {
            onStreamMarkdown?.invoke("*Call flow diagram requires AI to be enabled.*\n")
            return
        }
        
        try {
            // Build context with change type information and highlight changed lines
            // Include ALL files for comprehensive call flow analysis
            var filesContext = ""
            for (file in filesWithContent) {
                val changedLinesSet = file.changedLines?.toSet() ?: emptySet()
                val hasChangedLines = changedLinesSet.isNotEmpty()
                
                // Build content with line numbers and highlight changed lines
                val lines = file.content?.lines() ?: emptyList()
                val numberedContent = lines.mapIndexed { i, line ->
                    val lineNum = i + 1
                    if (hasChangedLines) {
                        val marker = if (lineNum in changedLinesSet) ">>>" else "   "
                        "$marker${lineNum.toString().padStart(4)}: $line"
                    } else {
                        "${lineNum.toString().padStart(5)}: $line"
                    }
                }.take(80).joinToString("\n")  // Limit lines for context
                
                val changeMarker = when (file.changeType.uppercase()) {
                    "ADD", "ADDED", "NEW" -> "[NEW FILE]"
                    "EDIT", "MODIFIED", "CHANGE" -> "[MODIFIED - ${changedLinesSet.size} lines changed]"
                    else -> ""
                }
                
                val changedLinesSummary = if (hasChangedLines && changedLinesSet.size <= 20) {
                    "\nChanged lines: ${changedLinesSet.sorted().joinToString(", ")}"
                } else if (hasChangedLines) {
                    "\nChanged lines: ${changedLinesSet.sorted().take(20).joinToString(", ")}... and ${changedLinesSet.size - 20} more"
                } else ""
                
                filesContext += "\n### File: ${file.path} $changeMarker$changedLinesSummary\n```\n$numberedContent\n```\n"
            }
            
            val flowPrompt = buildCallFlowPromptWithChanges(filesContext)
            
            logger.info("Generating call flow diagram for ${filesWithContent.size} files...")
            onStreamMarkdown?.invoke("*Generating call flow diagram for ${filesWithContent.size} files...*\n\n")
            
            // Use NON-streaming API - render diagrams only when complete
            val result = callChatCompletion(
                "You are a software architect analyzing code structure.",
                flowPrompt
            )
            
            // LOG RAW LLM OUTPUT FOR DEBUGGING - FULL PROMPT AND RESPONSE
            logLLMOutput("Call Flow Diagram (Streaming)", flowPrompt, result)
            
            if (result.isNullOrEmpty()) {
                logger.warn("Call flow diagram: No response from AI")
                onStreamMarkdown?.invoke("*AI did not return a response for call flow diagram.*\n")
            } else if (result.contains("NO_FLOW_DIAGRAM")) {
                onStreamMarkdown?.invoke("*${result}*\n")
                logger.info("  ℹ️ No meaningful call flow detected")
            } else {
                // Output the complete diagram at once
                onStreamMarkdown?.invoke(result)
                onStreamMarkdown?.invoke("\n\n")
                logger.info("  ✅ Call flow diagram generated successfully")
            }
        } catch (e: Exception) {
            logger.warn("Call flow generation failed: ${e.message}", e)
            onStreamMarkdown?.invoke("*Call flow diagram generation failed: ${e.message}*\n")
        }
    }
    
    /**
     * Build the call flow prompt - same as used in non-streaming version
     */
    private fun buildCallFlowPrompt(filesContext: String): String {
        return buildCallFlowPromptWithChanges(filesContext)
    }
    
    /**
     * Build call flow prompt with change highlighting instructions
     */
    private fun buildCallFlowPromptWithChanges(filesContext: String): String {
        return """
Analyze the following code files and create TWO diagrams showing how they interact.

IMPORTANT CONTEXT:
- Lines marked with ">>>" are CHANGED LINES in this PR - these are the modifications being reviewed
- Files marked [NEW FILE] are newly added
- Files marked [MODIFIED] have been edited
- Use this context to understand what changed and how it affects the call flow

$filesContext

IMPORTANT: If you cannot determine meaningful relationships between files (e.g., only one file, files don't interact, or only configuration files), respond with exactly:
"NO_FLOW_DIAGRAM - [brief reason]"

Otherwise, generate BOTH diagrams below:

### ASCII DIAGRAM:

CRITICAL: Use ONLY these basic ASCII characters - NO Unicode box-drawing characters:
- Plus sign: +
- Minus/dash: -
- Pipe: |
- Arrows: --> <-- 
- Letters, numbers, brackets, parentheses

DO NOT use Unicode characters like: ─ │ ┌ ┐ └ ┘ ├ ┤ ┬ ┴ ┼ ═ ║ etc.

Maximum width: 70 characters

Example format:
```
+----------------------+         +----------------------+
|  FileA.cs [MOD]      |         |  FileB.cs [NEW]      |
+----------------------+         +----------------------+
| + HandleJobAsync()*  |--mod--->| + GetEntitiesAsync() |
| + ShouldExecute()    |         | + UpsertAsync()      |
+----------------------+         +----------------------+
         |
         | mod
         v
+----------------------+
|  FileC.cs [MOD]      |
+----------------------+
```

Rules:
- [NEW] = new file, [MOD] = modified file
- Asterisk (*) after method name = changed method
- Arrow labels: --new--> or --mod--> for new/modified calls

### MERMAID DIAGRAM:

CRITICAL MERMAID SYNTAX RULES - Follow these EXACTLY to avoid parse errors:
1. Start with: flowchart TD
2. Define nodes FIRST, then edges
3. Use simple node IDs: A, B, C, D, etc.
4. Use double quotes for labels: A["Label text"]
5. Use <br/> for line breaks in labels (NOT \n)
6. Edge labels use |text| syntax: A -->|label| B
7. classDef must come AFTER all nodes and edges
8. class assignments must reference defined node IDs

VALID EXAMPLE:
```mermaid
flowchart TD
    A["FileA.cs MOD"]
    B["FileB.cs NEW"]
    C["FileC.cs MOD"]
    
    A -->|calls| B
    A -->|calls| C
    B -->|returns| A
    
    classDef newFile fill:#2ecc71,stroke:#27ae60
    classDef modFile fill:#f39c12,stroke:#e67e22
    
    class B newFile
    class A,C modFile
```

DO NOT:
- Use special characters in node IDs
- Use \n for newlines (use <br/> instead)
- Put classDef before node definitions
- Use undefined node IDs in class assignments
        """.trimIndent()
    }
    
    /**
     * Bugs & Quality Agent - Find logic errors, code quality issues
     * MATCHES VS CODE EXTENSION skPlugins.ts reviewBugsAndQuality EXACTLY
     */
    private fun runBugsAndQualityAgent(file: FileChange, prTitle: String): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        // Add line numbers - EXACTLY like VS Code
        val numberedContent = file.content?.lines()?.mapIndexed { i, line -> 
            "${i + 1}: $line" 
        }?.joinToString("\n") ?: ""
        
        val filesContext = "### File: ${file.path} (${file.changeType})\n```\n$numberedContent\n```\n"
        
        if (isAIAvailable()) {
            try {
                // Use exact prompts from AgentPrompts (matching VS Code)
                val systemPrompt = AgentPrompts.getBugsAndQualitySystemPrompt()
                val userPrompt = AgentPrompts.getBugsAndQualityUserPrompt(prTitle, filesContext)
                
                val result = callChatCompletion(systemPrompt, userPrompt)
                if (result != null) {
                    comments.addAll(parseAIReviewResponse(result, file.path, "Bugs & Quality"))
                }
            } catch (e: Exception) {
                logger.warn("Bugs agent failed: ${e.message}")
            }
        }
        
        // Fallback to pattern matching if AI unavailable or found nothing
        if (comments.isEmpty()) {
            comments.addAll(patternBasedBugsAnalysis(file))
        }
        
        return comments
    }
    
    /**
     * Security Agent - Find security vulnerabilities with SFI mapping
     * MATCHES VS CODE EXTENSION skPlugins.ts reviewSecurity EXACTLY
     */
    private fun runSecurityAgent(file: FileChange, prTitle: String): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        val numberedContent = file.content?.lines()?.mapIndexed { i, line -> 
            "${i + 1}: $line" 
        }?.joinToString("\n") ?: ""
        
        val filesContext = "### File: ${file.path} (${file.changeType})\n```\n$numberedContent\n```\n"
        
        if (isAIAvailable()) {
            try {
                // Use exact prompts from AgentPrompts (matching VS Code)
                val systemPrompt = AgentPrompts.getSecuritySystemPrompt()
                val userPrompt = AgentPrompts.getSecurityUserPrompt(prTitle, filesContext)
                
                val result = callChatCompletion(systemPrompt, userPrompt)
                if (result != null) {
                    comments.addAll(parseAIReviewResponse(result, file.path, "Security"))
                }
            } catch (e: Exception) {
                logger.warn("Security agent failed: ${e.message}")
            }
        }
        
        // Fallback to pattern matching
        if (comments.isEmpty()) {
            comments.addAll(patternBasedSecurityAnalysis(file))
        }
        
        return comments
    }
    
    /**
     * DRY Agent - Find duplicate code and suggest refactoring
     * MATCHES VS CODE EXTENSION skPlugins.ts detectDuplicates EXACTLY
     */
    private fun runDRYAgent(file: FileChange, prTitle: String): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        val numberedContent = file.content?.lines()?.mapIndexed { i, line -> 
            "${i + 1}: $line" 
        }?.joinToString("\n") ?: ""
        
        val filesContext = "### File: ${file.path} (${file.changeType})\n```\n$numberedContent\n```\n"
        
        if (isAIAvailable()) {
            try {
                // Use exact prompts from AgentPrompts (matching VS Code)
                val systemPrompt = AgentPrompts.getDRYSystemPrompt()
                val userPrompt = AgentPrompts.getDRYUserPrompt(prTitle, filesContext)
                
                val result = callChatCompletion(systemPrompt, userPrompt)
                if (result != null) {
                    comments.addAll(parseAIReviewResponse(result, file.path, "DRY Analysis"))
                }
            } catch (e: Exception) {
                logger.warn("DRY agent failed: ${e.message}")
            }
        }
        
        return comments
    }
    
    /**
     * Testing Agent - Suggest unit tests
     * MATCHES VS CODE EXTENSION skPlugins.ts suggestUnitTests EXACTLY
     */
    private fun runTestingAgent(file: FileChange, prTitle: String): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        // Skip if already a test file
        if (file.path.contains(".test.") || file.path.contains(".spec.") || 
            file.path.contains("Test") || file.path.contains("_test")) {
            return comments
        }
        
        val numberedContent = file.content?.lines()?.mapIndexed { i, line -> 
            "${i + 1}: $line" 
        }?.joinToString("\n") ?: ""
        
        val filesContext = "### File: ${file.path} (${file.changeType})\n```\n$numberedContent\n```\n"
        
        // Detect framework - same as VS Code
        val framework = when {
            file.path.endsWith(".ts") || file.path.endsWith(".tsx") -> "Jest (TypeScript)"
            file.path.endsWith(".js") || file.path.endsWith(".jsx") -> "Jest (JavaScript)"
            file.path.endsWith(".py") -> "pytest (Python)"
            file.path.endsWith(".cs") -> "xUnit (C#)"
            file.path.endsWith(".java") -> "JUnit (Java)"
            file.path.endsWith(".kt") -> "JUnit or Kotest (Kotlin)"
            else -> "Jest"
        }
        
        if (isAIAvailable()) {
            try {
                // Use exact prompts from AgentPrompts (matching VS Code)
                val systemPrompt = AgentPrompts.getTestingSystemPrompt(framework)
                val userPrompt = AgentPrompts.getTestingUserPrompt(prTitle, filesContext)
                
                val result = callChatCompletion(systemPrompt, userPrompt)
                if (result != null) {
                    comments.addAll(parseAIReviewResponse(result, file.path, "Testing"))
                }
            } catch (e: Exception) {
                logger.warn("Testing agent failed: ${e.message}")
            }
        }
        
        return comments
    }
    
    // ============================================================
    // STREAMING AGENT METHODS - Formatted output with progress indication
    // ============================================================
    
    /**
     * Format agent response for display - converts [ISSUE] blocks to readable markdown
     * This is the main entry point for formatting AI agent output
     */
    private fun formatAgentResponse(output: String): String {
        return formatOutputForDisplay(output)
    }
    
    /**
     * Strip REVIEW_DATA blocks and format [ISSUE] blocks for display
     * Matches VS Code's stripReviewDataForDisplay() function
     */
    private fun formatOutputForDisplay(output: String): String {
        var cleaned = output
        
        // Remove HTML comment markers (but keep content between them for parsing [ISSUE] blocks)
        cleaned = cleaned.replace(Regex("<!--\\s*REVIEW_DATA\\s*", RegexOption.IGNORE_CASE), "")
        cleaned = cleaned.replace(Regex("\\s*REVIEW_DATA\\s*-->", RegexOption.IGNORE_CASE), "")
        
        // Remove various headers the LLM might add
        cleaned = cleaned.replace(Regex("#+\\s*Structured\\s*Data\\s*Section\\s*", RegexOption.IGNORE_CASE), "")
        cleaned = cleaned.replace(Regex("\\*\\*Structured\\s*Data\\s*Section\\*\\*\\s*", RegexOption.IGNORE_CASE), "")
        cleaned = cleaned.replace(Regex("Structured\\s*Data\\s*Section:?\\s*", RegexOption.IGNORE_CASE), "")
        cleaned = cleaned.replace(Regex("#+\\s*Machine[- ]?Readable\\s*(Review\\s*)?Data\\s*", RegexOption.IGNORE_CASE), "")
        cleaned = cleaned.replace(Regex("\\*\\*Machine[- ]?Readable\\s*(Review\\s*)?Data\\*\\*\\s*", RegexOption.IGNORE_CASE), "")
        cleaned = cleaned.replace(Regex("Machine[- ]?Readable\\s*(Review\\s*)?Data:?\\s*", RegexOption.IGNORE_CASE), "")
        cleaned = cleaned.replace(Regex("^#+\\s*REVIEW[_\\s]?DATA\\s*$", setOf(RegexOption.IGNORE_CASE, RegexOption.MULTILINE)), "")
        cleaned = cleaned.replace(Regex("^\\*\\*REVIEW[_\\s]?DATA\\*\\*\\s*$", setOf(RegexOption.IGNORE_CASE, RegexOption.MULTILINE)), "")
        
        // Convert [ISSUE] blocks to readable markdown format
        cleaned = formatIssueBlocksForDisplay(cleaned)
        
        // Clean up artifacts
        cleaned = cleaned.replace(Regex("```\\s*```"), "")
        cleaned = cleaned.replace(Regex("```\\n\\s*```"), "")
        cleaned = cleaned.replace(Regex("\\n{3,}"), "\n\n")
        
        return cleaned.trim()
    }
    
    /**
     * Convert raw [ISSUE]...[/ISSUE] blocks into nicely formatted markdown
     * Matches VS Code's formatIssueBlocksForDisplay() function
     */
    private fun formatIssueBlocksForDisplay(output: String): String {
        val issueBlockRegex = Regex("\\[ISSUE\\]\\s*([\\s\\S]*?)\\s*\\[/ISSUE\\]", RegexOption.IGNORE_CASE)
        
        return issueBlockRegex.replace(output) { matchResult ->
            val content = matchResult.groupValues[1]
            
            // Parse fields from the block - handle both multi-line and single-line formats
            // Use lookahead to stop at next field keyword (LINE:, SEVERITY:, SFI_PILLAR:, etc.)
            val file = Regex("FILE:\\s*(.+?)(?=\\s+(?:LINE|SEVERITY|SFI_PILLAR|SFI_PRINCIPLE|COMMENT|SUGGESTED_CODE):|$)", 
                setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)).find(content)?.groupValues?.get(1)?.trim() ?: "Unknown file"
            
            val line = Regex("LINE:\\s*(\\d+)", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.trim() ?: "?"
            
            val severity = Regex("SEVERITY:\\s*(critical|warning|suggestion)", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.lowercase() ?: "suggestion"
            
            val sfiPillar = Regex("SFI_PILLAR:\\s*(.+?)(?=\\s+(?:SFI_PRINCIPLE|COMMENT|SUGGESTED_CODE):|$)", 
                setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)).find(content)?.groupValues?.get(1)?.trim() ?: "NONE"
            
            val sfiPrinciple = Regex("SFI_PRINCIPLE:\\s*(.+?)(?=\\s+(?:COMMENT|SUGGESTED_CODE):|$)", 
                setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)).find(content)?.groupValues?.get(1)?.trim() ?: "NONE"
            
            // COMMENT: capture everything between COMMENT: and SUGGESTED_CODE:
            val comment = Regex("COMMENT:\\s*(.+?)(?=\\s*SUGGESTED_CODE:|$)", 
                setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL)).find(content)?.groupValues?.get(1)?.trim() ?: ""
            
            // SUGGESTED_CODE: capture everything after it to the end of the block (greedy)
            var suggestedCode = Regex("SUGGESTED_CODE:\\s*\\n?([\\s\\S]*)", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.trim() ?: "NONE"
            
            // Detect language from file extension
            val ext = file.substringAfterLast('.', "").lowercase()
            val language = when (ext) {
                "ts", "tsx" -> "typescript"
                "js", "jsx" -> "javascript"
                "cs" -> "csharp"
                "py" -> "python"
                "java" -> "java"
                "kt" -> "kotlin"
                "go" -> "go"
                "rb" -> "ruby"
                "php" -> "php"
                "swift" -> "swift"
                "rs" -> "rust"
                "cpp", "c" -> "cpp"
                "json" -> "json"
                "yaml", "yml" -> "yaml"
                "xml" -> "xml"
                "html" -> "html"
                "css" -> "css"
                "sql" -> "sql"
                "sh" -> "bash"
                "ps1" -> "powershell"
                else -> ""
            }
            
            // Format severity with emoji
            val severityEmoji = when (severity) {
                "critical" -> "🔴"
                "warning" -> "🟡"
                else -> "🔵"
            }
            val severityLabel = severity.replaceFirstChar { it.uppercase() }
            
            // Get just the filename for cleaner display
            val fileName = file.substringAfterLast('/')
            
            // Build formatted output
            val sb = StringBuilder()
            sb.appendLine()
            sb.appendLine("#### $severityEmoji $severityLabel: `$fileName` (Line $line)")
            sb.appendLine()
            sb.appendLine("📁 **File:** `$file`")
            sb.appendLine()
            sb.appendLine(comment)
            sb.appendLine()
            
            // Add SFI info if present
            if ((sfiPillar.isNotEmpty() && sfiPillar.uppercase() != "NONE") || 
                (sfiPrinciple.isNotEmpty() && sfiPrinciple.uppercase() != "NONE")) {
                sb.appendLine("> 🔒 **Security (SFI)**")
                if (sfiPillar.isNotEmpty() && sfiPillar.uppercase() != "NONE") {
                    sb.appendLine("> - **Pillar:** $sfiPillar")
                }
                if (sfiPrinciple.isNotEmpty() && sfiPrinciple.uppercase() != "NONE") {
                    sb.appendLine("> - **Principle:** $sfiPrinciple")
                }
                sb.appendLine()
            }
            
            // Add suggested code if present with proper syntax highlighting
            if (suggestedCode.isNotEmpty() && suggestedCode.uppercase() != "NONE") {
                // Clean up the code - remove any leading/trailing markers
                suggestedCode = suggestedCode.replace(Regex("^```[\\w]*\\n?", RegexOption.IGNORE_CASE), "")
                    .replace(Regex("\\n?```$", RegexOption.IGNORE_CASE), "")
                    .trim()
                
                sb.appendLine("✅ **Suggested Fix:**")
                sb.appendLine()
                sb.appendLine("```$language")
                sb.appendLine(suggestedCode)
                sb.appendLine("```")
            }
            
            sb.appendLine()
            sb.appendLine("---")
            
            sb.toString()
        }
    }
    
    /**
     * Build combined context for ALL files - matches VS Code approach
     * Sends all files in one AI call for better context and fewer duplicates
     * Includes diff information to highlight which lines changed when available
     */
    private fun buildAllFilesContext(files: List<FileChange>): String {
        return files.mapNotNull { file ->
            if (file.content.isNullOrEmpty()) return@mapNotNull null
            
            val changedLinesSet = file.changedLines?.toSet() ?: emptySet()
            val hasChangedLines = changedLinesSet.isNotEmpty()
            
            // Build content with line numbers
            // If we have diff info, mark changed lines with '+', otherwise just show line numbers
            val numberedContent = file.content!!.lines().mapIndexed { i, line -> 
                val lineNum = i + 1
                if (hasChangedLines) {
                    // We have diff info - mark changed lines
                    val marker = if (lineNum in changedLinesSet) "+" else " "
                    "$marker${lineNum.toString().padStart(4)}: $line"
                } else {
                    // No diff info available - just show line numbers (review entire file)
                    "${lineNum.toString().padStart(5)}: $line"
                }
            }.joinToString("\n")
            
            // Add header with change summary
            val changeInfo = when {
                file.changeType == "add" -> "NEW FILE - review all lines"
                file.changeType == "delete" -> "DELETED FILE"
                hasChangedLines -> "MODIFIED - ${changedLinesSet.size} lines changed (marked with +)"
                else -> "MODIFIED - review all changes in this file"
            }
            
            // Only add diff-focused instructions if we actually have diff info
            val reviewInstructions = if (hasChangedLines && file.changeType == "edit") {
                """
**Changed Lines**: ${changedLinesSet.sorted().take(20).joinToString(", ")}${if (changedLinesSet.size > 20) " ... and ${changedLinesSet.size - 20} more" else ""}

**IMPORTANT**: Focus your review on the lines marked with '+' (changed lines). These are the modifications in this PR.
The unmarked lines provide context but are not part of this change."""
            } else {
                // No diff info - review entire file content
                ""
            }
            
            """
### File: ${file.path} (${file.changeType})
**Change Summary**: $changeInfo
$reviewInstructions

```
$numberedContent
```
""".trimIndent() + "\n"
        }.joinToString("\n")
    }
    
    /**
     * Bugs & Quality Agent - Reviews ALL files in ONE call (matches VS Code)
     * This prevents duplicate comments and provides cross-file context
     * NON-STREAMING: Waits for complete response before rendering
     */
    private fun runBugsAndQualityAgentAllFiles(
        files: List<FileChange>, 
        prTitle: String,
        onStreamMarkdown: ((String) -> Unit)?
    ): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        val filesContext = buildAllFilesContext(files)
        
        if (isAIAvailable()) {
            try {
                val systemPrompt = AgentPrompts.getBugsAndQualitySystemPrompt()
                val userPrompt = AgentPrompts.getBugsAndQualityUserPrompt(prTitle, filesContext)
                
                onStreamMarkdown?.invoke("*Analyzing code for bugs and quality issues...*\n\n")
                
                // NON-STREAMING: Get complete response first
                val fullResponse = callChatCompletion(systemPrompt, userPrompt)
                
                // LOG RAW LLM OUTPUT FOR DEBUGGING
                logLLMOutput("Bugs & Quality Agent", userPrompt, fullResponse)
                
                if (!fullResponse.isNullOrEmpty()) {
                    // Format the response: convert [ISSUE] blocks to readable markdown
                    val formattedResponse = formatAgentResponse(fullResponse)
                    if (formattedResponse.isNotEmpty()) {
                        onStreamMarkdown?.invoke(formattedResponse)
                        onStreamMarkdown?.invoke("\n\n")
                    }
                    
                    // Parse for structured comments
                    for (file in files) {
                        comments.addAll(parseAIReviewResponse(fullResponse, file.path, "Bugs & Quality"))
                    }
                }
            } catch (e: Exception) {
                logger.warn("Bugs agent failed: ${e.message}")
                onStreamMarkdown?.invoke("*Analysis failed: ${e.message}*\n\n")
            }
        } else {
            // Fallback to pattern matching
            for (file in files) {
                val patternComments = patternBasedBugsAnalysis(file)
                comments.addAll(patternComments)
            }
        }
        
        return comments
    }
    
    /**
     * Security Agent - Reviews ALL files in ONE call (matches VS Code)
     * NON-STREAMING: Waits for complete response before rendering
     */
    private fun runSecurityAgentAllFiles(
        files: List<FileChange>, 
        prTitle: String,
        onStreamMarkdown: ((String) -> Unit)?
    ): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        val filesContext = buildAllFilesContext(files)
        
        if (isAIAvailable()) {
            try {
                val systemPrompt = AgentPrompts.getSecuritySystemPrompt()
                val userPrompt = AgentPrompts.getSecurityUserPrompt(prTitle, filesContext)
                
                onStreamMarkdown?.invoke("*Analyzing code for security vulnerabilities...*\n\n")
                
                // NON-STREAMING: Get complete response first
                val fullResponse = callChatCompletion(systemPrompt, userPrompt)
                
                // LOG RAW LLM OUTPUT FOR DEBUGGING
                logLLMOutput("Security Agent", userPrompt, fullResponse)
                
                if (!fullResponse.isNullOrEmpty()) {
                    // Format the response: convert [ISSUE] blocks to readable markdown
                    val formattedResponse = formatAgentResponse(fullResponse)
                    if (formattedResponse.isNotEmpty()) {
                        onStreamMarkdown?.invoke(formattedResponse)
                        onStreamMarkdown?.invoke("\n\n")
                    }
                    
                    // Parse for structured comments
                    for (file in files) {
                        comments.addAll(parseAIReviewResponse(fullResponse, file.path, "Security"))
                    }
                }
            } catch (e: Exception) {
                logger.warn("Security agent failed: ${e.message}")
                onStreamMarkdown?.invoke("*Analysis failed: ${e.message}*\n\n")
            }
        } else {
            // Fallback to pattern matching
            for (file in files) {
                val patternComments = patternBasedSecurityAnalysis(file)
                comments.addAll(patternComments)
            }
        }
        
        return comments
    }
    
    /**
     * DRY Agent - Reviews ALL files in ONE call (critical for cross-file duplicates)
     * NON-STREAMING: Waits for complete response before rendering
     */
    private fun runDRYAgentAllFiles(
        files: List<FileChange>, 
        prTitle: String,
        onStreamMarkdown: ((String) -> Unit)?
    ): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        val filesContext = buildAllFilesContext(files)
        
        if (isAIAvailable()) {
            try {
                val systemPrompt = AgentPrompts.getDRYSystemPrompt()
                val userPrompt = AgentPrompts.getDRYUserPrompt(prTitle, filesContext)
                
                onStreamMarkdown?.invoke("*Analyzing code for duplicates...*\n\n")
                
                // NON-STREAMING: Get complete response first
                val fullResponse = callChatCompletion(systemPrompt, userPrompt)
                
                // LOG RAW LLM OUTPUT FOR DEBUGGING
                logLLMOutput("DRY Agent", userPrompt, fullResponse)
                
                if (!fullResponse.isNullOrEmpty()) {
                    // Format the response: convert [ISSUE] blocks to readable markdown
                    val formattedResponse = formatAgentResponse(fullResponse)
                    if (formattedResponse.isNotEmpty()) {
                        onStreamMarkdown?.invoke(formattedResponse)
                        onStreamMarkdown?.invoke("\n\n")
                    }
                    
                    // Parse for structured comments
                    for (file in files) {
                        comments.addAll(parseAIReviewResponse(fullResponse, file.path, "DRY Analysis"))
                    }
                }
            } catch (e: Exception) {
                logger.warn("DRY agent failed: ${e.message}")
                onStreamMarkdown?.invoke("*Analysis failed: ${e.message}*\n\n")
            }
        }
        
        return comments
    }
    
    /**
     * Testing Agent - Reviews ALL files in ONE call
     * NON-STREAMING: Waits for complete response before rendering
     */
    private fun runTestingAgentAllFiles(
        files: List<FileChange>, 
        prTitle: String,
        onStreamMarkdown: ((String) -> Unit)?
    ): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        val filesContext = buildAllFilesContext(files)
        
        // Detect framework from first file
        val framework = files.firstOrNull()?.let { file ->
            when {
                file.path.endsWith(".ts") || file.path.endsWith(".tsx") -> "Jest (TypeScript)"
                file.path.endsWith(".js") || file.path.endsWith(".jsx") -> "Jest (JavaScript)"
                file.path.endsWith(".py") -> "pytest (Python)"
                file.path.endsWith(".cs") -> "xUnit (C#)"
                file.path.endsWith(".java") -> "JUnit (Java)"
                file.path.endsWith(".kt") -> "JUnit or Kotest (Kotlin)"
                else -> "Jest"
            }
        } ?: "Jest"
        
        if (isAIAvailable()) {
            try {
                val systemPrompt = AgentPrompts.getTestingSystemPrompt(framework)
                val userPrompt = AgentPrompts.getTestingUserPrompt(prTitle, filesContext)
                
                onStreamMarkdown?.invoke("*Generating unit test suggestions...*\n\n")
                
                // NON-STREAMING: Get complete response first
                val fullResponse = callChatCompletion(systemPrompt, userPrompt)
                
                // LOG RAW LLM OUTPUT FOR DEBUGGING
                logLLMOutput("Testing Agent", userPrompt, fullResponse)
                
                if (!fullResponse.isNullOrEmpty()) {
                    // Format the response: convert [ISSUE] blocks to readable markdown
                    val formattedResponse = formatAgentResponse(fullResponse)
                    if (formattedResponse.isNotEmpty()) {
                        onStreamMarkdown?.invoke(formattedResponse)
                        onStreamMarkdown?.invoke("\n\n")
                    }
                    
                    // Parse for structured comments
                    for (file in files) {
                        comments.addAll(parseAIReviewResponse(fullResponse, file.path, "Testing"))
                    }
                }
            } catch (e: Exception) {
                logger.warn("Testing agent failed: ${e.message}")
                onStreamMarkdown?.invoke("*Analysis failed: ${e.message}*\n\n")
            }
        }
        
        return comments
    }
    
    /**
     * Bugs & Quality Agent with streaming - streams progress, then shows formatted output
     * @deprecated Use runBugsAndQualityAgentAllFiles instead
     */
    private fun runBugsAndQualityAgentStreaming(
        file: FileChange, 
        prTitle: String,
        onStreamMarkdown: ((String) -> Unit)?
    ): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        val numberedContent = file.content?.lines()?.mapIndexed { i, line -> 
            "${i + 1}: $line" 
        }?.joinToString("\n") ?: ""
        
        val filesContext = "### File: ${file.path} (${file.changeType})\n```\n$numberedContent\n```\n"
        
        if (isAIAvailable()) {
            try {
                val systemPrompt = AgentPrompts.getBugsAndQualitySystemPrompt()
                val userPrompt = AgentPrompts.getBugsAndQualityUserPrompt(prTitle, filesContext)
                
                // Stream filtered content (hides REVIEW_DATA) while collecting full response
                val fullResponse = callChatCompletionStreamingFiltered(systemPrompt, userPrompt) { chunk ->
                    onStreamMarkdown?.invoke(chunk)
                }
                
                // Parse the full response for structured comments
                if (!fullResponse.isNullOrEmpty()) {
                    comments.addAll(parseAIReviewResponse(fullResponse, file.path, "Bugs & Quality"))
                }
                
                onStreamMarkdown?.invoke("\n\n")
            } catch (e: Exception) {
                logger.warn("Bugs agent streaming failed: ${e.message}")
                onStreamMarkdown?.invoke("*Analysis failed*\n\n")
            }
        } else {
            // Fallback to pattern matching
            val patternComments = patternBasedBugsAnalysis(file)
            for (c in patternComments) {
                streamReviewComment(onStreamMarkdown, c)
                comments.add(c)
            }
        }
        
        return comments
    }
    
    /**
     * Security Agent with streaming - streams progress, then shows formatted output
     */
    private fun runSecurityAgentStreaming(
        file: FileChange, 
        prTitle: String,
        onStreamMarkdown: ((String) -> Unit)?
    ): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        val numberedContent = file.content?.lines()?.mapIndexed { i, line -> 
            "${i + 1}: $line" 
        }?.joinToString("\n") ?: ""
        
        val filesContext = "### File: ${file.path} (${file.changeType})\n```\n$numberedContent\n```\n"
        
        if (isAIAvailable()) {
            try {
                val systemPrompt = AgentPrompts.getSecuritySystemPrompt()
                val userPrompt = AgentPrompts.getSecurityUserPrompt(prTitle, filesContext)
                
                // Stream filtered content (hides REVIEW_DATA) while collecting full response
                val fullResponse = callChatCompletionStreamingFiltered(systemPrompt, userPrompt) { chunk ->
                    onStreamMarkdown?.invoke(chunk)
                }
                
                onStreamMarkdown?.invoke("\n\n")
                
                // Parse the full response for structured comments
                if (!fullResponse.isNullOrEmpty()) {
                    comments.addAll(parseAIReviewResponse(fullResponse, file.path, "Security"))
                }
            } catch (e: Exception) {
                logger.warn("Security agent streaming failed: ${e.message}")
                onStreamMarkdown?.invoke("*Analysis failed*\n\n")
            }
        } else {
            // Fallback to pattern matching
            val patternComments = patternBasedSecurityAnalysis(file)
            for (c in patternComments) {
                streamReviewComment(onStreamMarkdown, c)
                comments.add(c)
            }
        }
        
        return comments
    }
    
    /**
     * DRY Agent with streaming - streams AI output character by character
     */
    private fun runDRYAgentStreaming(
        file: FileChange, 
        prTitle: String,
        onStreamMarkdown: ((String) -> Unit)?
    ): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        val numberedContent = file.content?.lines()?.mapIndexed { i, line -> 
            "${i + 1}: $line" 
        }?.joinToString("\n") ?: ""
        
        val filesContext = "### File: ${file.path} (${file.changeType})\n```\n$numberedContent\n```\n"
        
        if (isAIAvailable()) {
            try {
                val systemPrompt = AgentPrompts.getDRYSystemPrompt()
                val userPrompt = AgentPrompts.getDRYUserPrompt(prTitle, filesContext)
                
                // Stream filtered content (hides REVIEW_DATA) while collecting full response
                val fullResponse = callChatCompletionStreamingFiltered(systemPrompt, userPrompt) { chunk ->
                    onStreamMarkdown?.invoke(chunk)
                }
                
                onStreamMarkdown?.invoke("\n\n")
                
                // Parse the full response for structured comments
                if (!fullResponse.isNullOrEmpty()) {
                    comments.addAll(parseAIReviewResponse(fullResponse, file.path, "DRY Analysis"))
                }
            } catch (e: Exception) {
                logger.warn("DRY agent streaming failed: ${e.message}")
                onStreamMarkdown?.invoke("*Analysis failed*\n\n")
            }
        }
        
        return comments
    }
    
    /**
     * Testing Agent with streaming - streams AI output character by character
     */
    private fun runTestingAgentStreaming(
        file: FileChange, 
        prTitle: String,
        onStreamMarkdown: ((String) -> Unit)?
    ): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        // Skip if already a test file
        if (file.path.contains(".test.") || file.path.contains(".spec.") || 
            file.path.contains("Test") || file.path.contains("_test")) {
            onStreamMarkdown?.invoke("*Skipped - already a test file*\n\n")
            return comments
        }
        
        val numberedContent = file.content?.lines()?.mapIndexed { i, line -> 
            "${i + 1}: $line" 
        }?.joinToString("\n") ?: ""
        
        val filesContext = "### File: ${file.path} (${file.changeType})\n```\n$numberedContent\n```\n"
        
        // Detect framework
        val framework = when {
            file.path.endsWith(".ts") || file.path.endsWith(".tsx") -> "Jest (TypeScript)"
            file.path.endsWith(".js") || file.path.endsWith(".jsx") -> "Jest (JavaScript)"
            file.path.endsWith(".py") -> "pytest (Python)"
            file.path.endsWith(".cs") -> "xUnit (C#)"
            file.path.endsWith(".java") -> "JUnit (Java)"
            file.path.endsWith(".kt") -> "JUnit or Kotest (Kotlin)"
            else -> "Jest"
        }
        
        if (isAIAvailable()) {
            try {
                val systemPrompt = AgentPrompts.getTestingSystemPrompt(framework)
                val userPrompt = AgentPrompts.getTestingUserPrompt(prTitle, filesContext)
                
                // Stream filtered content (hides REVIEW_DATA) while collecting full response
                val fullResponse = callChatCompletionStreamingFiltered(systemPrompt, userPrompt) { chunk ->
                    onStreamMarkdown?.invoke(chunk)
                }
                
                onStreamMarkdown?.invoke("\n\n")
                
                // Parse the full response for structured comments
                if (!fullResponse.isNullOrEmpty()) {
                    comments.addAll(parseAIReviewResponse(fullResponse, file.path, "Testing"))
                }
            } catch (e: Exception) {
                logger.warn("Testing agent streaming failed: ${e.message}")
                onStreamMarkdown?.invoke("*Analysis failed*\n\n")
            }
        }
        
        return comments
    }

    /**
     * Parse AI review response to extract REVIEW_DATA blocks
     */
    private fun parseAIReviewResponse(response: String, defaultFilePath: String, category: String): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        
        // Find REVIEW_DATA section
        val dataPattern = Regex("""<!--\s*REVIEW_DATA\s*(.*?)\s*REVIEW_DATA\s*-->""", RegexOption.DOT_MATCHES_ALL)
        val dataMatch = dataPattern.find(response)
        
        if (dataMatch != null) {
            val dataSection = dataMatch.groupValues[1]
            
            // Parse individual issues
            val issuePattern = Regex("""\[ISSUE\](.*?)\[/ISSUE\]""", RegexOption.DOT_MATCHES_ALL)
            for (issueMatch in issuePattern.findAll(dataSection)) {
                val issueContent = issueMatch.groupValues[1]
                
                val filePath = extractField(issueContent, "FILE") ?: defaultFilePath
                val line = extractField(issueContent, "LINE")?.toIntOrNull() ?: 1
                val severity = extractField(issueContent, "SEVERITY")?.lowercase() ?: "suggestion"
                val sfiPillar = extractField(issueContent, "SFI_PILLAR")
                val sfiPrinciple = extractField(issueContent, "SFI_PRINCIPLE")
                val comment = extractField(issueContent, "COMMENT") ?: ""
                val suggestedCode = extractField(issueContent, "SUGGESTED_CODE")
                
                comments.add(ReviewComment(
                    filePath = filePath,
                    line = line,
                    severity = severity,
                    category = category,
                    comment = comment,
                    suggestedCode = suggestedCode,
                    sfiPillar = sfiPillar,
                    sfiPrinciple = sfiPrinciple
                ))
            }
        }
        
        return comments
    }
    
    /**
     * Extract a field from issue content
     */
    private fun extractField(content: String, fieldName: String): String? {
        val pattern = Regex("""$fieldName:\s*(.+?)(?=\n[A-Z_]+:|$)""", RegexOption.DOT_MATCHES_ALL)
        return pattern.find(content)?.groupValues?.get(1)?.trim()
    }
    
    /**
     * Pattern-based bugs analysis fallback
     */
    private fun patternBasedBugsAnalysis(file: FileChange): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        val lines = file.content?.lines() ?: return comments
        
        for ((i, line) in lines.withIndex()) {
            val lineNum = i + 1
            
            // Empty catch blocks
            if (line.matches(Regex(""".*catch\s*\([^)]*\)\s*\{\s*\}.*"""))) {
                comments.add(ReviewComment(
                    filePath = file.path,
                    line = lineNum,
                    severity = "warning",
                    category = "Bugs & Quality",
                    comment = "Empty catch block swallows exceptions silently. Consider logging the error or rethrowing.",
                    suggestedCode = "catch (Exception ex) {\n    logger.error(\"Error occurred\", ex);\n    throw;\n}"
                ))
            }
            
            // TODO/FIXME comments
            if (line.contains(Regex("""//\s*(TODO|FIXME|HACK|XXX)""", RegexOption.IGNORE_CASE))) {
                comments.add(ReviewComment(
                    filePath = file.path,
                    line = lineNum,
                    severity = "suggestion",
                    category = "Bugs & Quality",
                    comment = "Found TODO/FIXME comment. Consider addressing this before merging or creating a work item to track it."
                ))
            }
        }
        
        return comments
    }
    
    /**
     * Pattern-based security analysis fallback
     */
    private fun patternBasedSecurityAnalysis(file: FileChange): List<ReviewComment> {
        val comments = mutableListOf<ReviewComment>()
        val lines = file.content?.lines() ?: return comments
        
        for ((i, line) in lines.withIndex()) {
            val lineNum = i + 1
            
            // Hardcoded secrets
            if (line.contains(Regex("""(password|secret|api[_-]?key|token|connectionstring)\s*=\s*["'][^"']+["']""", RegexOption.IGNORE_CASE))) {
                comments.add(ReviewComment(
                    filePath = file.path,
                    line = lineNum,
                    severity = "critical",
                    category = "Security",
                    comment = "🔒 **Hardcoded secret detected!** Secrets should be stored in secure configuration (Azure Key Vault, environment variables, or Secret Manager).",
                    sfiPillar = "Protect Identities and Secrets",
                    sfiPrinciple = "Secure by Default",
                    suggestedCode = "// Use configuration:\nval secret = config[\"SecretName\"]\n// Or environment variable:\nval secret = System.getenv(\"SECRET_NAME\")"
                ))
            }
            
            // SQL Injection patterns
            if (line.contains(Regex("""(SELECT|INSERT|UPDATE|DELETE).*\+.*\+""", RegexOption.IGNORE_CASE))) {
                comments.add(ReviewComment(
                    filePath = file.path,
                    line = lineNum,
                    severity = "critical",
                    category = "Security",
                    comment = "🔒 **SQL Injection vulnerability!** Use parameterized queries instead of string concatenation.",
                    sfiPillar = "Protect Engineering Systems",
                    sfiPrinciple = "Secure by Design",
                    suggestedCode = "// Use parameterized queries:\nval stmt = connection.prepareStatement(\"SELECT * FROM users WHERE id = ?\")\nstmt.setString(1, userId)"
                ))
            }
        }
        
        return comments
    }
}
