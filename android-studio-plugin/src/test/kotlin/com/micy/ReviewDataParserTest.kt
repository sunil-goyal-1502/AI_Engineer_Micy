package com.micy

import org.junit.Assert.*
import org.junit.Test

/**
 * Comprehensive tests for REVIEW_DATA parsing
 * Tests all agent output formats: Bugs, Security, DRY, Testing
 * 
 * Run with: ./gradlew test
 */
class ReviewDataParserTest {

    // ============================================================
    // REGEX PATTERNS - Must match SemanticKernelService.kt exactly
    // ============================================================
    
    private val issueBlockRegex = Regex("""\[ISSUE\]\s*([\s\S]*?)\s*\[/ISSUE\]""", RegexOption.IGNORE_CASE)
    private val fileRegex = Regex("""FILE:\s*([^\n]+)""", RegexOption.IGNORE_CASE)
    private val lineRegex = Regex("""LINE:\s*(\d+)""", RegexOption.IGNORE_CASE)
    private val severityRegex = Regex("""SEVERITY:\s*(critical|warning|suggestion)""", RegexOption.IGNORE_CASE)
    private val sfiPillarRegex = Regex("""SFI_PILLAR:\s*([^\n]+)""", RegexOption.IGNORE_CASE)
    private val sfiPrincipleRegex = Regex("""SFI_PRINCIPLE:\s*([^\n]+)""", RegexOption.IGNORE_CASE)
    private val commentRegex = Regex("""COMMENT:\s*([\s\S]*?)(?=\nSUGGESTED_CODE:|$)""", RegexOption.IGNORE_CASE)
    private val suggestedCodeRegex = Regex("""SUGGESTED_CODE:\s*\n?([\s\S]*)""", RegexOption.IGNORE_CASE)

    // ============================================================
    // TEST: DRY Agent Output
    // ============================================================
    
    @Test
    fun `test DRY agent output parsing with multi-line suggested code`() {
        val dryAgentOutput = """
<!-- REVIEW_DATA
[ISSUE]
FILE: /src/services/Core/AIHubMTProcessor/JobProcessors/EmailPersonalizationEvalJobProcessor.cs
LINE: 176
SEVERITY: warning
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: 🔄 DUPLICATE CODE DETECTED: The TTL update try-catch blocks for personas (lines 176-187) and test set (lines 190-201) are nearly identical (~12 lines each). Violates DRY principle.
SUGGESTED_CODE:
// Add this private method to EmailPersonalizationEvalJobProcessor class
private async Task<bool> ExecuteTTLUpdateWithLoggingAsync(
    string entityName,
    Func<int, Task> updateAction,
    int ttlDays)
{
    try
    {
        _logger.LogInformation("Updating {EntityName} with TTL {TTLDays} days", entityName, ttlDays);
        await updateAction(ttlDays);
        return true;
    }
    catch (Exception ex)
    {
        _logger.LogError(ex, "Failed to update {EntityName}", entityName);
        return false;
    }
}

// Usage:
bool success = await ExecuteTTLUpdateWithLoggingAsync("personas", UpdateAsync, 30);
[/ISSUE]
REVIEW_DATA -->
"""
        val matches = issueBlockRegex.findAll(dryAgentOutput).toList()
        assertEquals("Should find 1 issue block", 1, matches.size)
        
        val content = matches[0].groupValues[1]
        
        val file = fileRegex.find(content)?.groupValues?.get(1)?.trim()
        assertEquals("/src/services/Core/AIHubMTProcessor/JobProcessors/EmailPersonalizationEvalJobProcessor.cs", file)
        
        val line = lineRegex.find(content)?.groupValues?.get(1)?.trim()
        assertEquals("176", line)
        
        val severity = severityRegex.find(content)?.groupValues?.get(1)?.lowercase()
        assertEquals("warning", severity)
        
        val sfiPillar = sfiPillarRegex.find(content)?.groupValues?.get(1)?.trim()
        assertEquals("NONE", sfiPillar)
        
        val comment = commentRegex.find(content)?.groupValues?.get(1)?.trim()
        assertTrue("Comment should contain DUPLICATE CODE", comment?.contains("DUPLICATE CODE") == true)
        
        val suggestedCode = suggestedCodeRegex.find(content)?.groupValues?.get(1)?.trim()
        assertNotNull("Suggested code should not be null", suggestedCode)
        assertTrue("Suggested code should contain method definition", suggestedCode?.contains("ExecuteTTLUpdateWithLoggingAsync") == true)
        assertTrue("Suggested code should contain try-catch", suggestedCode?.contains("try") == true)
        assertTrue("Suggested code should contain usage example", suggestedCode?.contains("// Usage:") == true)
    }

    // ============================================================
    // TEST: Security Agent Output with SFI
    // ============================================================
    
    @Test
    fun `test Security agent output parsing with SFI pillar and principle`() {
        val securityAgentOutput = """
<!-- REVIEW_DATA
[ISSUE]
FILE: /src/controllers/AuthController.cs
LINE: 45
SEVERITY: critical
SFI_PILLAR: Protect Identities and Secrets
SFI_PRINCIPLE: Secure by Default
COMMENT: 🔒 HARDCODED SECRET: API key is hardcoded in the source code. This exposes sensitive credentials and violates security best practices.
SUGGESTED_CODE:
// Move to configuration/secrets management
private readonly IConfiguration _configuration;

public AuthController(IConfiguration configuration)
{
    _configuration = configuration;
}

// Usage:
var apiKey = _configuration["ApiKeys:ExternalService"];
[/ISSUE]
REVIEW_DATA -->
"""
        val matches = issueBlockRegex.findAll(securityAgentOutput).toList()
        assertEquals("Should find 1 issue block", 1, matches.size)
        
        val content = matches[0].groupValues[1]
        
        val file = fileRegex.find(content)?.groupValues?.get(1)?.trim()
        assertEquals("/src/controllers/AuthController.cs", file)
        
        val line = lineRegex.find(content)?.groupValues?.get(1)?.trim()
        assertEquals("45", line)
        
        val severity = severityRegex.find(content)?.groupValues?.get(1)?.lowercase()
        assertEquals("critical", severity)
        
        val sfiPillar = sfiPillarRegex.find(content)?.groupValues?.get(1)?.trim()
        assertEquals("Protect Identities and Secrets", sfiPillar)
        
        val sfiPrinciple = sfiPrincipleRegex.find(content)?.groupValues?.get(1)?.trim()
        assertEquals("Secure by Default", sfiPrinciple)
        
        val comment = commentRegex.find(content)?.groupValues?.get(1)?.trim()
        assertTrue("Comment should contain HARDCODED SECRET", comment?.contains("HARDCODED SECRET") == true)
        
        val suggestedCode = suggestedCodeRegex.find(content)?.groupValues?.get(1)?.trim()
        assertTrue("Suggested code should contain IConfiguration", suggestedCode?.contains("IConfiguration") == true)
    }

    // ============================================================
    // TEST: Bugs & Quality Agent Output
    // ============================================================
    
    @Test
    fun `test Bugs agent output parsing with null check issue`() {
        val bugsAgentOutput = """
<!-- REVIEW_DATA
[ISSUE]
FILE: /src/services/UserService.ts
LINE: 23
SEVERITY: warning
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: 🐛 POTENTIAL NULL REFERENCE: The 'user' object may be null but is accessed without null check. This could cause runtime errors.
SUGGESTED_CODE:
// Add null check before accessing user properties
if (user == null) {
    throw new Error("User not found");
}

const userName = user.name;
const userEmail = user.email;
[/ISSUE]
[ISSUE]
FILE: /src/services/UserService.ts
LINE: 56
SEVERITY: suggestion
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: 📝 CODE QUALITY: Consider using optional chaining for safer property access.
SUGGESTED_CODE:
// Use optional chaining
const userName = user?.name ?? "Unknown";
const userEmail = user?.email ?? "";
[/ISSUE]
REVIEW_DATA -->
"""
        val matches = issueBlockRegex.findAll(bugsAgentOutput).toList()
        assertEquals("Should find 2 issue blocks", 2, matches.size)
        
        // Test first issue (warning)
        val content1 = matches[0].groupValues[1]
        val severity1 = severityRegex.find(content1)?.groupValues?.get(1)?.lowercase()
        assertEquals("warning", severity1)
        val line1 = lineRegex.find(content1)?.groupValues?.get(1)?.trim()
        assertEquals("23", line1)
        
        // Test second issue (suggestion)
        val content2 = matches[1].groupValues[1]
        val severity2 = severityRegex.find(content2)?.groupValues?.get(1)?.lowercase()
        assertEquals("suggestion", severity2)
        val line2 = lineRegex.find(content2)?.groupValues?.get(1)?.trim()
        assertEquals("56", line2)
        
        val suggestedCode2 = suggestedCodeRegex.find(content2)?.groupValues?.get(1)?.trim()
        assertTrue("Should contain optional chaining", suggestedCode2?.contains("?.") == true)
    }

    // ============================================================
    // TEST: Testing Agent Output
    // ============================================================
    
    @Test
    fun `test Testing agent output parsing with unit test code`() {
        val testingAgentOutput = """
<!-- REVIEW_DATA
[ISSUE]
FILE: /src/services/CalculatorService.ts
LINE: 1
SEVERITY: suggestion
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: 🧪 MISSING TESTS: The CalculatorService class lacks unit test coverage. Here are comprehensive tests.
SUGGESTED_CODE:
// Test file: CalculatorService.test.ts
import { describe, it, expect } from '@jest/globals';
import { CalculatorService } from './CalculatorService';

describe('CalculatorService', () => {
    let calculator: CalculatorService;

    beforeEach(() => {
        calculator = new CalculatorService();
    });

    describe('add', () => {
        it('should add two positive numbers', () => {
            expect(calculator.add(2, 3)).toBe(5);
        });

        it('should handle negative numbers', () => {
            expect(calculator.add(-1, 1)).toBe(0);
        });

        it('should handle zero', () => {
            expect(calculator.add(0, 0)).toBe(0);
        });
    });

    describe('divide', () => {
        it('should divide two numbers', () => {
            expect(calculator.divide(10, 2)).toBe(5);
        });

        it('should throw error for division by zero', () => {
            expect(() => calculator.divide(10, 0)).toThrow('Division by zero');
        });
    });
});
[/ISSUE]
REVIEW_DATA -->
"""
        val matches = issueBlockRegex.findAll(testingAgentOutput).toList()
        assertEquals("Should find 1 issue block", 1, matches.size)
        
        val content = matches[0].groupValues[1]
        
        val file = fileRegex.find(content)?.groupValues?.get(1)?.trim()
        assertEquals("/src/services/CalculatorService.ts", file)
        
        val severity = severityRegex.find(content)?.groupValues?.get(1)?.lowercase()
        assertEquals("suggestion", severity)
        
        val comment = commentRegex.find(content)?.groupValues?.get(1)?.trim()
        assertTrue("Comment should contain MISSING TESTS", comment?.contains("MISSING TESTS") == true)
        
        val suggestedCode = suggestedCodeRegex.find(content)?.groupValues?.get(1)?.trim()
        assertNotNull("Suggested code should not be null", suggestedCode)
        assertTrue("Should contain describe block", suggestedCode?.contains("describe(") == true)
        assertTrue("Should contain it block", suggestedCode?.contains("it(") == true)
        assertTrue("Should contain expect", suggestedCode?.contains("expect(") == true)
        assertTrue("Should contain beforeEach", suggestedCode?.contains("beforeEach") == true)
    }

    // ============================================================
    // TEST: Multiple Issues from Different Agents
    // ============================================================
    
    @Test
    fun `test parsing multiple issues from combined agent output`() {
        val combinedOutput = """
<!-- REVIEW_DATA
[ISSUE]
FILE: /src/api/endpoints.cs
LINE: 100
SEVERITY: critical
SFI_PILLAR: Protect Networks
SFI_PRINCIPLE: Secure by Design
COMMENT: 🔒 SQL INJECTION: User input is directly concatenated into SQL query without parameterization.
SUGGESTED_CODE:
// Use parameterized query
var query = "SELECT * FROM Users WHERE Id = @userId";
var command = new SqlCommand(query, connection);
command.Parameters.AddWithValue("@userId", userId);
[/ISSUE]
[ISSUE]
FILE: /src/utils/helpers.cs
LINE: 25
SEVERITY: warning
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: 🔄 DUPLICATE CODE: This validation logic is duplicated in 3 other files.
SUGGESTED_CODE:
// Extract to shared validator
public static class InputValidator
{
    public static bool IsValidEmail(string email)
    {
        return Regex.IsMatch(email, @"^[^@\s]+@[^@\s]+\.[^@\s]+$");
    }
}
[/ISSUE]
[ISSUE]
FILE: /src/models/User.cs
LINE: 10
SEVERITY: suggestion
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: 📝 Consider adding data annotations for validation.
SUGGESTED_CODE:
public class User
{
    [Required]
    [StringLength(100)]
    public string Name { get; set; }

    [Required]
    [EmailAddress]
    public string Email { get; set; }
}
[/ISSUE]
REVIEW_DATA -->
"""
        val matches = issueBlockRegex.findAll(combinedOutput).toList()
        assertEquals("Should find 3 issue blocks", 3, matches.size)
        
        // Verify each severity level is correctly parsed
        val severities = matches.map { match ->
            val content = match.groupValues[1]
            severityRegex.find(content)?.groupValues?.get(1)?.lowercase()
        }
        
        assertTrue("Should contain critical", "critical" in severities)
        assertTrue("Should contain warning", "warning" in severities)
        assertTrue("Should contain suggestion", "suggestion" in severities)
        
        // Verify SFI fields for security issue
        val securityIssue = matches[0].groupValues[1]
        val pillar = sfiPillarRegex.find(securityIssue)?.groupValues?.get(1)?.trim()
        assertEquals("Protect Networks", pillar)
    }

    // ============================================================
    // TEST: Edge Cases
    // ============================================================
    
    @Test
    fun `test parsing with code containing special characters`() {
        val outputWithSpecialChars = """
<!-- REVIEW_DATA
[ISSUE]
FILE: /src/utils/regex.ts
LINE: 15
SEVERITY: suggestion
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: Consider using a more robust regex pattern.
SUGGESTED_CODE:
// Regex with special characters
const emailPattern = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const urlPattern = /https?:\/\/(www\.)?[-a-zA-Z0-9@:%._\+~#=]{1,256}\.[a-zA-Z0-9()]{1,6}\b([-a-zA-Z0-9()@:%_\+.~#?&//=]*)/;

// Usage with template literals
const message = `Email: ${'$'}{userEmail} matches pattern: ${'$'}{emailPattern.test(userEmail)}`;
[/ISSUE]
REVIEW_DATA -->
"""
        val matches = issueBlockRegex.findAll(outputWithSpecialChars).toList()
        assertEquals("Should find 1 issue block", 1, matches.size)
        
        val content = matches[0].groupValues[1]
        val suggestedCode = suggestedCodeRegex.find(content)?.groupValues?.get(1)?.trim()
        
        assertNotNull("Should parse code with special chars", suggestedCode)
        assertTrue("Should contain regex pattern", suggestedCode?.contains("emailPattern") == true)
        assertTrue("Should contain template literal", suggestedCode?.contains("{userEmail}") == true)
    }

    @Test
    fun `test parsing with empty suggested code`() {
        val outputWithNoneCode = """
<!-- REVIEW_DATA
[ISSUE]
FILE: /docs/README.md
LINE: 50
SEVERITY: suggestion
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: Documentation could be improved with more examples.
SUGGESTED_CODE:
NONE
[/ISSUE]
REVIEW_DATA -->
"""
        val matches = issueBlockRegex.findAll(outputWithNoneCode).toList()
        assertEquals("Should find 1 issue block", 1, matches.size)
        
        val content = matches[0].groupValues[1]
        val suggestedCode = suggestedCodeRegex.find(content)?.groupValues?.get(1)?.trim()
        
        assertEquals("NONE", suggestedCode)
    }

    @Test
    fun `test parsing Python code suggestions`() {
        val pythonOutput = """
<!-- REVIEW_DATA
[ISSUE]
FILE: /src/utils/data_processor.py
LINE: 42
SEVERITY: warning
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: 🐛 Exception handling is too broad. Catch specific exceptions.
SUGGESTED_CODE:
# Use specific exception handling
try:
    result = process_data(input_data)
except ValueError as e:
    logger.error(f"Invalid value: {e}")
    raise
except IOError as e:
    logger.error(f"IO error: {e}")
    return None
except Exception as e:
    logger.critical(f"Unexpected error: {e}")
    raise
[/ISSUE]
REVIEW_DATA -->
"""
        val matches = issueBlockRegex.findAll(pythonOutput).toList()
        assertEquals("Should find 1 issue block", 1, matches.size)
        
        val content = matches[0].groupValues[1]
        val file = fileRegex.find(content)?.groupValues?.get(1)?.trim()
        assertTrue("Should be Python file", file?.endsWith(".py") == true)
        
        val suggestedCode = suggestedCodeRegex.find(content)?.groupValues?.get(1)?.trim()
        assertTrue("Should contain Python try-except", suggestedCode?.contains("except ValueError") == true)
        assertTrue("Should contain f-string", suggestedCode?.contains("f\"") == true)
    }

    // ============================================================
    // TEST: Language Detection from File Extension
    // ============================================================
    
    @Test
    fun `test language detection from file extensions`() {
        val testCases: Map<String, String> = mapOf(
            "/path/to/file.cs" to "csharp",
            "/path/to/file.ts" to "typescript",
            "/path/to/file.tsx" to "typescript",
            "/path/to/file.js" to "javascript",
            "/path/to/file.jsx" to "javascript",
            "/path/to/file.py" to "python",
            "/path/to/file.java" to "java",
            "/path/to/file.kt" to "kotlin",
            "/path/to/file.go" to "go",
            "/path/to/file.rb" to "ruby",
            "/path/to/file.php" to "php",
            "/path/to/file.swift" to "swift",
            "/path/to/file.rs" to "rust",
            "/path/to/file.cpp" to "cpp",
            "/path/to/file.c" to "cpp",
            "/path/to/file.json" to "json",
            "/path/to/file.yaml" to "yaml",
            "/path/to/file.yml" to "yaml",
            "/path/to/file.xml" to "xml",
            "/path/to/file.html" to "html",
            "/path/to/file.css" to "css",
            "/path/to/file.sql" to "sql",
            "/path/to/file.sh" to "bash",
            "/path/to/file.ps1" to "powershell",
            "/path/to/file.unknown" to ""
        )
        
        for ((filePath, expectedLang) in testCases) {
            val ext = filePath.substringAfterLast('.', "").lowercase()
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
            assertEquals("Language for $filePath", expectedLang, language)
        }
    }

    // ============================================================
    // TEST: Format Output Display
    // ============================================================
    
    @Test
    fun `test formatted output contains all required elements`() {
        val input = """
[ISSUE]
FILE: /src/test/Example.cs
LINE: 42
SEVERITY: warning
SFI_PILLAR: Protect Identities and Secrets
SFI_PRINCIPLE: Secure by Default
COMMENT: Test issue comment
SUGGESTED_CODE:
public void TestMethod() { }
[/ISSUE]
"""
        val matchResult = issueBlockRegex.find(input)
        assertNotNull("Should find issue block", matchResult)
        val content: String = matchResult!!.groupValues[1]
        
        val file: String = fileRegex.find(content)?.groupValues?.get(1)?.trim() ?: ""
        val line: String = lineRegex.find(content)?.groupValues?.get(1)?.trim() ?: "?"
        val severity: String = severityRegex.find(content)?.groupValues?.get(1)?.lowercase() ?: "suggestion"
        val sfiPillar: String = sfiPillarRegex.find(content)?.groupValues?.get(1)?.trim() ?: "NONE"
        val sfiPrinciple: String = sfiPrincipleRegex.find(content)?.groupValues?.get(1)?.trim() ?: "NONE"
        val comment: String = commentRegex.find(content)?.groupValues?.get(1)?.trim() ?: ""
        val suggestedCode: String = suggestedCodeRegex.find(content)?.groupValues?.get(1)?.trim() ?: "NONE"
        
        // Build formatted output like SemanticKernelService does
        val ext = file.substringAfterLast('.', "").lowercase()
        val language = if (ext == "cs") "csharp" else ""
        val severityEmoji = when (severity) {
            "critical" -> "🔴"
            "warning" -> "🟡"
            else -> "🔵"
        }
        val fileName = file.substringAfterLast('/')
        
        val formatted = buildString {
            appendLine("#### $severityEmoji ${severity.replaceFirstChar { it.uppercase() }}: `$fileName` (Line $line)")
            appendLine()
            appendLine("📁 **File:** `$file`")
            appendLine()
            appendLine(comment)
            appendLine()
            if (sfiPillar.uppercase() != "NONE" || sfiPrinciple.uppercase() != "NONE") {
                appendLine("> 🔒 **Security (SFI)**")
                if (sfiPillar.uppercase() != "NONE") appendLine("> - **Pillar:** $sfiPillar")
                if (sfiPrinciple.uppercase() != "NONE") appendLine("> - **Principle:** $sfiPrinciple")
                appendLine()
            }
            if (suggestedCode.uppercase() != "NONE") {
                appendLine("✅ **Suggested Fix:**")
                appendLine()
                appendLine("```$language")
                appendLine(suggestedCode)
                appendLine("```")
            }
        }
        
        assertTrue("Should contain severity emoji", formatted.contains("🟡"))
        assertTrue("Should contain Warning label", formatted.contains("Warning"))
        assertTrue("Should contain filename", formatted.contains("Example.cs"))
        assertTrue("Should contain line number", formatted.contains("Line 42"))
        assertTrue("Should contain file path", formatted.contains("/src/test/Example.cs"))
        assertTrue("Should contain SFI section", formatted.contains("Security (SFI)"))
        assertTrue("Should contain pillar", formatted.contains("Protect Identities and Secrets"))
        assertTrue("Should contain principle", formatted.contains("Secure by Default"))
        assertTrue("Should contain suggested fix header", formatted.contains("Suggested Fix"))
        assertTrue("Should contain code block", formatted.contains("```csharp"))
    }

    // ============================================================
    // TEST: Single-line ISSUE format (LLM sometimes returns all fields on one line)
    // ============================================================
    
    @Test
    fun `test parsing single-line ISSUE format from LLM`() {
        // This is ACTUAL LLM output where everything is on one line
        val singleLineIssue = """
[ISSUE] FILE: /src/services/PersonaStorageService.cs LINE: 124 SEVERITY: warning SFI_PILLAR: Monitor and Detect Threats SFI_PRINCIPLE: Secure Operations COMMENT: Missing comprehensive audit logging for security-sensitive TTL update operations. SUGGESTED_CODE: public async Task UpdateAsync() { } [/ISSUE]
"""
        val matchResult = issueBlockRegex.find(singleLineIssue)
        assertNotNull("Should find issue block even in single-line format", matchResult)
        
        val content = matchResult!!.groupValues[1]
        
        // Use the IMPROVED regex patterns that handle single-line format
        // These match what's now in SemanticKernelService.formatIssueBlocksForDisplay
        val filePattern = Regex("FILE:\\s*(.+?)(?=\\s+(?:LINE|SEVERITY|SFI_PILLAR|SFI_PRINCIPLE|COMMENT|SUGGESTED_CODE):|$)", 
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
        val file = filePattern.find(content)?.groupValues?.get(1)?.trim() ?: ""
        
        val line = Regex("LINE:\\s*(\\d+)", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.trim() ?: "?"
        
        val severity = Regex("SEVERITY:\\s*(critical|warning|suggestion)", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.lowercase() ?: ""
        
        val sfiPillarPattern = Regex("SFI_PILLAR:\\s*(.+?)(?=\\s+(?:SFI_PRINCIPLE|COMMENT|SUGGESTED_CODE):|$)", 
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
        val sfiPillar = sfiPillarPattern.find(content)?.groupValues?.get(1)?.trim() ?: ""
        
        val sfiPrinciplePattern = Regex("SFI_PRINCIPLE:\\s*(.+?)(?=\\s+(?:COMMENT|SUGGESTED_CODE):|$)", 
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
        val sfiPrinciple = sfiPrinciplePattern.find(content)?.groupValues?.get(1)?.trim() ?: ""
        
        val commentPattern = Regex("COMMENT:\\s*(.+?)(?=\\s*SUGGESTED_CODE:|$)", 
            setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL))
        val comment = commentPattern.find(content)?.groupValues?.get(1)?.trim() ?: ""
        
        val suggestedCode = Regex("SUGGESTED_CODE:\\s*(.+)", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.trim() ?: ""
        
        // Verify all fields parsed correctly
        assertEquals("FILE should be parsed correctly", "/src/services/PersonaStorageService.cs", file)
        assertEquals("LINE should be parsed correctly", "124", line)
        assertEquals("SEVERITY should be parsed correctly", "warning", severity)
        assertEquals("SFI_PILLAR should be parsed correctly", "Monitor and Detect Threats", sfiPillar)
        assertEquals("SFI_PRINCIPLE should be parsed correctly", "Secure Operations", sfiPrinciple)
        assertTrue("COMMENT should contain audit logging text", comment.contains("Missing comprehensive audit logging"))
        assertTrue("SUGGESTED_CODE should contain code", suggestedCode.contains("UpdateAsync"))
    }
    
    // ============================================================
    // END-TO-END TEST: Agent Output → Markdown → HTML
    // This test validates the FULL rendering pipeline
    // ============================================================
    
    @Test
    fun `test END TO END agent output renders suggested code as pre block`() {
        // Step 1: Simulate agent output with ISSUE block
        val agentOutput = """
<!-- REVIEW_DATA
[ISSUE]
FILE: /src/Example.cs
LINE: 42
SEVERITY: warning
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: Code needs improvement
SUGGESTED_CODE:
public void FixedMethod()
{
    // Fixed implementation
    Console.WriteLine("Fixed!");
}
[/ISSUE]
REVIEW_DATA -->
"""
        
        // Step 2: Format agent response (extract and format ISSUE blocks)
        val formattedMarkdown = formatAgentResponse(agentOutput)
        
        println("=== FORMATTED MARKDOWN ===")
        println(formattedMarkdown)
        
        // Verify markdown contains code block
        assertTrue("Formatted markdown should contain code block", 
            formattedMarkdown.contains("```"))
        assertTrue("Formatted markdown should contain suggested code", 
            formattedMarkdown.contains("FixedMethod"))
        
        // Step 3: Convert markdown to HTML
        val html = convertMarkdownToHtml(formattedMarkdown)
        
        println("=== GENERATED HTML ===")
        println(html)
        
        // Step 4: Validate HTML output
        // Should have <pre><code> blocks, NOT raw placeholders
        assertFalse("HTML should NOT contain CODEBLOCK placeholder", 
            html.contains("XXXCODEBLOCK"))
        assertFalse("HTML should NOT contain PLACEHOLDER text", 
            html.contains("PLACEHOLDER"))
        assertFalse("HTML should NOT contain %% markers", 
            html.contains("%%"))
        
        // Should have proper HTML
        assertTrue("HTML should contain pre tag", html.contains("<pre>"))
        assertTrue("HTML should contain code tag", html.contains("<code"))
        assertTrue("HTML should contain the actual code", html.contains("FixedMethod"))
        assertTrue("HTML should contain Console.WriteLine", html.contains("Console.WriteLine"))
        
        // Count pre blocks - should have at least 1
        val preCount = Regex("<pre>").findAll(html).count()
        assertTrue("Should have at least 1 pre block for suggested code", preCount >= 1)
    }
    
    @Test
    fun `test END TO END ASCII diagram renders as single pre block not table`() {
        // Simulate Call Flow Diagram output
        val callFlowOutput = """
## ASCII DIAGRAM:

```
+----------------------------------+
| EmailPersonalizationEval         |
| JobProcessor.cs [MOD]            |
+----------------------------------+
| + HandleJobAsync()*              |
| + ShouldExecute()                |
+----------------------------------+
         |                    |
         | mod                | mod
         v                    v
+-------------------+  +-------------------+
| PersonaStorage    |  | TestSetStorage    |
| Service.cs [MOD]  |  | Service.cs [MOD]  |
+-------------------+  +-------------------+
```
"""
        
        val html = convertMarkdownToHtml(callFlowOutput)
        
        println("=== ASCII DIAGRAM HTML ===")
        println(html)
        
        // Validate
        assertFalse("HTML should NOT contain placeholders", html.contains("XXXCODEBLOCK"))
        assertFalse("HTML should NOT contain table (ASCII art parsed as table)", html.contains("<table>"))
        assertTrue("HTML should contain pre tag", html.contains("<pre>"))
        assertTrue("HTML should contain the box drawing", html.contains("+----------------------------------+"))
        assertTrue("HTML should contain file name", html.contains("EmailPersonalizationEval"))
        
        // Should be exactly 1 pre block
        val preCount = Regex("<pre>").findAll(html).count()
        assertEquals("Should have exactly 1 pre block", 1, preCount)
    }
    
    // ============================================================
    // HELPER: Format agent response (simulates SemanticKernelService.formatAgentResponse)
    // ============================================================
    
    private fun formatAgentResponse(agentOutput: String): String {
        // Extract ISSUE blocks and format them for display
        val issueBlocks = issueBlockRegex.findAll(agentOutput).toList()
        
        if (issueBlocks.isEmpty()) {
            // No structured data, return as-is (minus REVIEW_DATA markers)
            return agentOutput
                .replace(Regex("<!-- REVIEW_DATA[\\s\\S]*?REVIEW_DATA -->"), "")
                .trim()
        }
        
        val sb = StringBuilder()
        for (match in issueBlocks) {
            val content = match.groupValues[1]
            
            val file = fileRegex.find(content)?.groupValues?.get(1)?.trim() ?: ""
            val line = lineRegex.find(content)?.groupValues?.get(1)?.trim() ?: ""
            val severity = severityRegex.find(content)?.groupValues?.get(1)?.lowercase() ?: "suggestion"
            val comment = commentRegex.find(content)?.groupValues?.get(1)?.trim() ?: ""
            val suggestedCode = suggestedCodeRegex.find(content)?.groupValues?.get(1)?.trim() ?: ""
            
            val severityEmoji = when(severity) {
                "critical" -> "🔴"
                "warning" -> "🟡"
                else -> "🔵"
            }
            
            val filename = file.substringAfterLast("/")
            val language = when {
                filename.endsWith(".cs") -> "csharp"
                filename.endsWith(".kt") -> "kotlin"
                filename.endsWith(".ts") -> "typescript"
                filename.endsWith(".js") -> "javascript"
                else -> ""
            }
            
            sb.appendLine("---")
            sb.appendLine()
            sb.appendLine("$severityEmoji **${severity.replaceFirstChar { it.uppercase() }}** - `$filename` (Line $line)")
            sb.appendLine()
            sb.appendLine("📁 `$file`")
            sb.appendLine()
            sb.appendLine(comment)
            sb.appendLine()
            
            if (suggestedCode.isNotEmpty() && suggestedCode.uppercase() != "NONE") {
                sb.appendLine("✅ **Suggested Fix:**")
                sb.appendLine()
                sb.appendLine("```$language")
                sb.appendLine(suggestedCode)
                sb.appendLine("```")
                sb.appendLine()
            }
        }
        
        return sb.toString()
    }
    
    // ============================================================
    // HELPER: Convert markdown to HTML (simulates MarkdownViewer.convertMarkdownToHtml)
    // ============================================================
    
    private fun convertMarkdownToHtml(markdown: String): String {
        if (markdown.isBlank()) return ""
        
        var html = markdown
        
        // Filter out REVIEW_DATA blocks
        html = html.replace(Regex("<!-- REVIEW_DATA[\\s\\S]*?REVIEW_DATA -->"), "")
        
        // Filter out raw [ISSUE]...[/ISSUE] blocks
        html = html.replace(Regex("\\[ISSUE\\][\\s\\S]*?\\[/ISSUE\\]", RegexOption.IGNORE_CASE), "")
        
        // First, extract and preserve ALL code blocks before any processing
        val codeBlocks = mutableListOf<Pair<String, String>>() // language, content
        val mermaidBlocks = mutableListOf<String>()
        
        // Extract mermaid blocks first
        html = html.replace(Regex("```mermaid\\s*([\\s\\S]*?)```", RegexOption.IGNORE_CASE)) { match ->
            val mermaidContent = match.groupValues[1].trim()
            mermaidBlocks.add(mermaidContent)
            "XXXMERMAIDBLOCKXXX${mermaidBlocks.size - 1}XXXENDXXX"
        }
        
        // Extract code blocks with language
        html = html.replace(Regex("```(\\w+)\\s*([\\s\\S]*?)```")) { match ->
            val lang = match.groupValues[1]
            val code = match.groupValues[2].trimStart('\n', '\r').trimEnd('\n', '\r')
            codeBlocks.add(Pair(lang, code))
            "XXXCODEBLOCKXXX${codeBlocks.size - 1}XXXENDXXX"
        }
        
        // Extract code blocks without language (including ASCII art)
        html = html.replace(Regex("```\\s*([\\s\\S]*?)```")) { match ->
            val code = match.groupValues[1].trimStart('\n', '\r').trimEnd('\n', '\r')
            codeBlocks.add(Pair("", code))
            "XXXCODEBLOCKXXX${codeBlocks.size - 1}XXXENDXXX"
        }
        
        // Escape HTML
        html = html.replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
        
        // Headers
        html = html.replace(Regex("^#### (.+)$", RegexOption.MULTILINE), "<h4>$1</h4>")
        html = html.replace(Regex("^### (.+)$", RegexOption.MULTILINE), "<h3>$1</h3>")
        html = html.replace(Regex("^## (.+)$", RegexOption.MULTILINE), "<h2>$1</h2>")
        html = html.replace(Regex("^# (.+)$", RegexOption.MULTILINE), "<h1>$1</h1>")
        
        // Bold
        html = html.replace(Regex("\\*\\*(.+?)\\*\\*"), "<strong>$1</strong>")
        
        // Italic - be careful not to match our placeholders
        html = html.replace(Regex("(?<!\\*)\\*([^*]+)\\*(?!\\*)"), "<em>$1</em>")
        html = html.replace(Regex("(?<!_)_([^_]+)_(?!_)")) { match ->
            // Don't convert if it looks like part of a placeholder
            if (match.value.contains("XXX")) match.value else "<em>${match.groupValues[1]}</em>"
        }
        
        // Horizontal rules
        html = html.replace(Regex("^-{3,}$", RegexOption.MULTILINE), "<hr>")
        
        // NOW restore mermaid blocks (after all text processing)
        // Escape HTML entities so they're preserved as text for mermaid.js
        for ((index, mermaidContent) in mermaidBlocks.withIndex()) {
            val escapedMermaid = mermaidContent
                .replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
            html = html.replace(
                "XXXMERMAIDBLOCKXXX${index}XXXENDXXX",
                "<div class=\"mermaid\">\n$escapedMermaid\n</div>"
            )
        }
        
        // NOW restore code blocks (after all text processing)
        for ((index, codeBlock) in codeBlocks.withIndex()) {
            val (lang, code) = codeBlock
            val escapedCode = code
                .replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
            val langClass = if (lang.isNotEmpty()) " class=\"language-$lang\"" else ""
            html = html.replace(
                "XXXCODEBLOCKXXX${index}XXXENDXXX",
                "<pre><code$langClass>$escapedCode</code></pre>"
            )
        }
        
        // Paragraphs - but NOT inside pre/code blocks
        val preBlocks = mutableListOf<String>()
        html = html.replace(Regex("<pre><code[^>]*>[\\s\\S]*?</code></pre>")) { match ->
            preBlocks.add(match.value)
            "XXXPREBLOCKXXX${preBlocks.size - 1}XXXENDXXX"
        }
        
        html = html.replace(Regex("\n\n+"), "</p><p>")
        html = "<p>$html</p>"
        
        for ((index, preBlock) in preBlocks.withIndex()) {
            html = html.replace("XXXPREBLOCKXXX${index}XXXENDXXX", preBlock)
        }
        
        // Clean up
        html = html.replace("<p></p>", "")
        html = html.replace(Regex("<p>\\s*<(h[1-6]|hr|pre|ul|ol|table|blockquote|div)"), "<$1")
        html = html.replace(Regex("</(h[1-6]|hr|pre|ul|ol|table|blockquote|div)>\\s*</p>"), "</$1>")
        
        return html
    }

    // ============================================================
    // END-TO-END TESTS: Complete LLM Output → HTML Rendering
    // These tests validate the FULL pipeline from raw LLM response
    // to final rendered HTML, catching any regressions
    // ============================================================

    @Test
    fun `test END TO END mermaid diagram renders as div not empty`() {
        // This is ACTUAL LLM output - must render correctly
        val llmOutput = """
## MERMAID DIAGRAM:

```mermaid
flowchart TD
    A["EmailPersonalizationEvalJobProcessor.cs<br/>MODIFIED<br/>+ HandleJobAsync*"]
    B["PersonaStorageService.cs<br/>MODIFIED<br/>+ GetPersonasAsync"]
    C["TestSetStorageService.cs<br/>MODIFIED<br/>+ GetTestSetAsync"]
    
    A -->|injects and calls| B
    A -->|injects and calls| C
    
    classDef modFile fill:#f39c12,stroke:#e67e22,color:#000
    class A,B,C modFile
```
"""
        val html = convertMarkdownToHtml(llmOutput)
        
        // Must contain mermaid div
        assertTrue("HTML must contain <div class=\"mermaid\">", 
            html.contains("<div class=\"mermaid\">"))
        
        // Mermaid div must NOT be empty
        val mermaidDivRegex = Regex("<div class=\"mermaid\">\\s*([\\s\\S]*?)\\s*</div>")
        val mermaidMatch = mermaidDivRegex.find(html)
        assertNotNull("Must find mermaid div in HTML", mermaidMatch)
        
        val mermaidContent = mermaidMatch?.groupValues?.get(1)?.trim() ?: ""
        assertTrue("Mermaid div must not be empty", mermaidContent.isNotEmpty())
        
        // Must contain the actual flowchart content
        assertTrue("Mermaid must contain flowchart TD", mermaidContent.contains("flowchart TD"))
        assertTrue("Mermaid must contain node definitions", mermaidContent.contains("A["))
        // Arrows are escaped as &gt; in HTML but browser renders as >
        assertTrue("Mermaid must contain arrows (escaped)", mermaidContent.contains("--&gt;"))
        assertTrue("Mermaid must contain classDef", mermaidContent.contains("classDef"))
    }

    @Test
    fun `test END TO END mermaid with br tags preserves them for JS`() {
        // This is ACTUAL LLM output with <br/> in mermaid labels
        val llmOutput = """
```mermaid
flowchart TD
    A["EmailPersonalizationEvalJobProcessor.cs<br/>MODIFIED<br/>+ HandleJobAsync*"]
    B["PersonaStorageService.cs<br/>MODIFIED"]
    A -->|calls| B
```
"""
        val html = convertMarkdownToHtml(llmOutput)
        
        // Must contain mermaid div
        assertTrue("HTML must contain mermaid div", html.contains("<div class=\"mermaid\">"))
        
        val mermaidDivRegex = Regex("<div class=\"mermaid\">\\s*([\\s\\S]*?)\\s*</div>")
        val mermaidMatch = mermaidDivRegex.find(html)
        assertNotNull("Must find mermaid div", mermaidMatch)
        
        val mermaidContent = mermaidMatch?.groupValues?.get(1)?.trim() ?: ""
        
        // The <br/> must be escaped as &lt;br/&gt; in HTML
        // so that when browser renders it, textContent gives us <br/> for mermaid.js
        assertTrue("br tags must be escaped for preservation", 
            mermaidContent.contains("&lt;br/&gt;"))
        
        // The content must NOT have actual <br> HTML elements (which would be stripped by textContent)
        assertFalse("Must not have unescaped <br>", 
            mermaidContent.contains("<br>") || mermaidContent.contains("<br/>"))
    }

    @Test
    fun `test END TO END ASCII diagram renders as pre block not table`() {
        // This is ACTUAL LLM output with ASCII diagram
        val llmOutput = """
## ASCII DIAGRAM:

```
+----------------------------------+
| EmailPersonalizationEval         |
| JobProcessor.cs [MOD]            |
+----------------------------------+
| + HandleJobAsync()*              |
| + ShouldExecute()                |
+----------------------------------+
         |
         | calls
         v
+-------------------+
| PersonaStorage    |
| Service.cs [MOD]  |
+-------------------+
```
"""
        val html = convertMarkdownToHtml(llmOutput)
        
        // Must contain <pre><code> for ASCII art
        assertTrue("ASCII diagram must be in <pre> block", 
            html.contains("<pre><code>"))
        
        // Must NOT be rendered as table
        assertFalse("ASCII diagram must NOT be rendered as <table>", 
            html.contains("<table>"))
        
        // Must preserve box drawing characters
        assertTrue("Must preserve + character", html.contains("+"))
        assertTrue("Must preserve | character", html.contains("|"))
        assertTrue("Must preserve - character", html.contains("-"))
    }

    @Test
    fun `test END TO END combined ASCII and mermaid diagrams render correctly`() {
        // ACTUAL LLM output with BOTH diagram types
        val llmOutput = """
## ASCII DIAGRAM:

```
+----------------------------------+
| EmailPersonalizationEval         |
| JobProcessor.cs [MOD]            |
+----------------------------------+
         |
         v
+-------------------+
| PersonaStorage    |
+-------------------+
```

## MERMAID DIAGRAM:

```mermaid
flowchart TD
    A["JobProcessor.cs"] -->|calls| B["StorageService.cs"]
    B -->|returns| C["Entity.cs"]
    
    classDef modFile fill:#f39c12
    class A,B,C modFile
```

--- END OF Call Flow Diagram ---
"""
        val html = convertMarkdownToHtml(llmOutput)
        
        // ASCII must be in pre block
        assertTrue("ASCII diagram must be in <pre> block", 
            html.contains("<pre><code>"))
        
        // Mermaid must be in div
        assertTrue("Mermaid diagram must be in mermaid div", 
            html.contains("<div class=\"mermaid\">"))
        
        // Verify mermaid content is not empty
        val mermaidDivRegex = Regex("<div class=\"mermaid\">\\s*([\\s\\S]*?)\\s*</div>")
        val mermaidMatch = mermaidDivRegex.find(html)
        assertNotNull("Must find mermaid div", mermaidMatch)
        val mermaidContent = mermaidMatch?.groupValues?.get(1)?.trim() ?: ""
        assertTrue("Mermaid content must not be empty", mermaidContent.isNotEmpty())
        assertTrue("Mermaid must contain flowchart", mermaidContent.contains("flowchart"))
        
        // Both diagrams must coexist
        val preCount = Regex("<pre>").findAll(html).count()
        val mermaidCount = Regex("<div class=\"mermaid\">").findAll(html).count()
        assertEquals("Should have 1 pre block for ASCII", 1, preCount)
        assertEquals("Should have 1 mermaid div", 1, mermaidCount)
    }

    @Test
    fun `test END TO END complex mermaid with styling renders correctly`() {
        // Complex mermaid with classDef, multiple nodes, styling
        val llmOutput = """
```mermaid
flowchart TD
    A["EmailPersonalizationEvalJobProcessor.cs<br/>MODIFIED<br/>+ HandleJobAsync*<br/>+ ShouldExecute<br/>- _personaStorageService*<br/>- _testSetStorageService*"]
    B["PersonaStorageService.cs<br/>MODIFIED<br/>+ GetPersonasAsync<br/>+ UpsertPersonasAsync*"]
    C["TestSetStorageService.cs<br/>MODIFIED<br/>+ GetTestSetAsync<br/>+ UpsertTestSetAsync*"]
    D["EmailPersonalizationEntityGatewayAccessor.cs<br/>MODIFIED<br/>+ GetEntitiesAsync*<br/>+ UpsertEntitiesAsync*"]
    E["SdsStorageClient.cs<br/>MODIFIED<br/>+ GetEntitiesFromStorage<br/>+ UpsertEntityInStorage"]
    F["EmailPersonalizationStorageEntity.cs<br/>MODIFIED<br/>+ SystemExpirationDateTime*"]
    G["EvaluationStateService.cs<br/>MODIFIED<br/>+ IsPersonaOrTestSetGenerationNeededAsync"]
    H["IEvaluationStateService.cs<br/>MODIFIED<br/>+ IsTTLUpdateJobEnabled*<br/>+ GetTTLDaysAsync*"]
    
    A -->|injects and calls| B
    A -->|injects and calls| C
    A -->|calls via interface| G
    B -->|calls| D
    C -->|calls| D
    D -->|calls| E
    E -->|returns entities with| F
    G -->|implements| H
    G -->|checks existence via| B
    G -->|checks existence via| C
    
    classDef modFile fill:#f39c12,stroke:#e67e22,color:#000
    
    class A,B,C,D,E,F,G,H modFile
```
"""
        val html = convertMarkdownToHtml(llmOutput)
        
        // Must contain mermaid div
        assertTrue("Must contain mermaid div", html.contains("<div class=\"mermaid\">"))
        
        // Extract mermaid content and verify it's complete
        val mermaidDivRegex = Regex("<div class=\"mermaid\">\\s*([\\s\\S]*?)\\s*</div>")
        val mermaidMatch = mermaidDivRegex.find(html)
        assertNotNull("Must find mermaid div", mermaidMatch)
        
        val mermaidContent = mermaidMatch?.groupValues?.get(1)?.trim() ?: ""
        
        // Verify all 8 nodes are present
        assertTrue("Must contain node A", mermaidContent.contains("A["))
        assertTrue("Must contain node B", mermaidContent.contains("B["))
        assertTrue("Must contain node C", mermaidContent.contains("C["))
        assertTrue("Must contain node D", mermaidContent.contains("D["))
        assertTrue("Must contain node E", mermaidContent.contains("E["))
        assertTrue("Must contain node F", mermaidContent.contains("F["))
        assertTrue("Must contain node G", mermaidContent.contains("G["))
        assertTrue("Must contain node H", mermaidContent.contains("H["))
        
        // Verify relationships (arrows are escaped as &gt; in HTML)
        assertTrue("Must contain arrows (escaped)", mermaidContent.contains("--&gt;"))
        assertTrue("Must contain edge labels", mermaidContent.contains("|injects and calls|"))
        
        // Verify <br/> tags are escaped for preservation by mermaid.js
        assertTrue("Must have escaped br tags", mermaidContent.contains("&lt;br/&gt;"))
        
        // Verify styling
        assertTrue("Must contain classDef", mermaidContent.contains("classDef modFile"))
        assertTrue("Must contain class assignment", mermaidContent.contains("class A,B,C,D,E,F,G,H modFile"))
        
        // Must NOT have placeholders showing
        assertFalse("Must not have MERMAID placeholder", html.contains("XXXMERMAIDBLOCKXXX"))
        assertFalse("Must not have CODE placeholder", html.contains("XXXCODEBLOCKXXX"))
        assertFalse("Must not have PRE placeholder", html.contains("XXXPREBLOCKXXX"))
    }

    @Test
    fun `test END TO END suggested code with special characters renders correctly`() {
        // Code with generics, arrows, special chars
        val llmOutput = """
✅ **Suggested Fix:**

```csharp
private async Task<bool> ExecuteTTLUpdateWithLoggingAsync<T>(
    string entityName,
    Func<int, Task<T>> updateAction,
    int ttlDays) where T : class
{
    try
    {
        _logger.LogInformation("Updating {EntityName} with TTL {TTLDays} days", entityName, ttlDays);
        var result = await updateAction(ttlDays);
        return result != null;
    }
    catch (Exception ex) when (ex is not OperationCanceledException)
    {
        _logger.LogError(ex, "Failed to update {EntityName}", entityName);
        return false;
    }
}
```
"""
        val html = convertMarkdownToHtml(llmOutput)
        
        // Must be in pre/code block with language
        assertTrue("Must contain pre block", html.contains("<pre><code"))
        assertTrue("Must have csharp language class", html.contains("class=\"language-csharp\""))
        
        // HTML entities must be escaped inside code
        assertTrue("< must be escaped as &lt;", html.contains("&lt;T&gt;"))
        assertTrue("Generic constraint must be escaped", html.contains("where T : class"))
        
        // Must NOT have placeholders
        assertFalse("Must not have CODE placeholder", html.contains("XXXCODEBLOCKXXX"))
    }

    @Test
    fun `test END TO END full review with all components renders correctly`() {
        // Complete review output with issues, ASCII, mermaid
        val llmOutput = """
# Code Review Summary

## Issues Found

### 🔴 Critical: SQL Injection

📁 `UserService.cs` (Line 45)

The query uses string concatenation which is vulnerable.

```csharp
// Bad
var query = "SELECT * FROM Users WHERE Id = " + userId;

// Good
var query = "SELECT * FROM Users WHERE Id = @userId";
```

---

## ASCII DIAGRAM:

```
+---------------+
| UserService   |
+---------------+
       |
       v
+---------------+
| Database      |
+---------------+
```

## MERMAID DIAGRAM:

```mermaid
flowchart LR
    A[UserService] --> B[Database]
    B --> C[Response]
```

--- END OF REVIEW ---
"""
        val html = convertMarkdownToHtml(llmOutput)
        
        // Headers must render
        assertTrue("Must have h1", html.contains("<h1>"))
        assertTrue("Must have h2", html.contains("<h2>"))
        assertTrue("Must have h3", html.contains("<h3>"))
        
        // Code block must render with language
        assertTrue("Must have code block", html.contains("<pre><code"))
        assertTrue("Must have csharp language", html.contains("class=\"language-csharp\""))
        
        // ASCII in pre block
        assertTrue("ASCII must be in pre block", html.contains("<pre><code>"))
        
        // Mermaid in div
        assertTrue("Mermaid must be in div", html.contains("<div class=\"mermaid\">"))
        
        // Mermaid content not empty
        val mermaidDivRegex = Regex("<div class=\"mermaid\">\\s*([\\s\\S]*?)\\s*</div>")
        val mermaidMatch = mermaidDivRegex.find(html)
        assertNotNull("Must find mermaid div", mermaidMatch)
        val mermaidContent = mermaidMatch?.groupValues?.get(1)?.trim() ?: ""
        assertTrue("Mermaid must contain flowchart", mermaidContent.contains("flowchart"))
        assertTrue("Mermaid must contain nodes", mermaidContent.contains("A["))
        
        // No placeholders
        assertFalse("No MERMAID placeholder", html.contains("XXXMERMAIDBLOCKXXX"))
        assertFalse("No CODE placeholder", html.contains("XXXCODEBLOCKXXX"))
        assertFalse("No PRE placeholder", html.contains("XXXPREBLOCKXXX"))
        
        // Horizontal rule must render
        assertTrue("Must have hr", html.contains("<hr>"))
        
        // Emojis preserved
        assertTrue("Must have emoji", html.contains("🔴"))
    }

    @Test
    fun `test END TO END raw ISSUE blocks are filtered out from display`() {
        // This is the bug case - [ISSUE] blocks appearing without REVIEW_DATA wrapper
        val llmOutput = """
## Code Review

Here's my analysis:

[ISSUE]
FILE: /src/services/PersonaStorageService.cs
LINE: 124
SEVERITY: warning
SFI_PILLAR: Monitor and Detect Threats
SFI_PRINCIPLE: Secure Operations
COMMENT: Missing comprehensive audit logging for security-sensitive TTL update operations.
SUGGESTED_CODE:
public async Task UpdatePersonasWithTTLAsync(int ttlDays)
{
    using var activity = activitySource.StartActivity();
    logger.LogWarning("SECURITY AUDIT: TTL update initiated");
}
[/ISSUE]

Some more analysis text here.
"""
        val html = convertMarkdownToHtml(llmOutput)
        
        // The [ISSUE] block content must NOT appear in the rendered HTML
        assertFalse("Must not contain [ISSUE] tag", html.contains("[ISSUE]"))
        assertFalse("Must not contain [/ISSUE] tag", html.contains("[/ISSUE]"))
        assertFalse("Must not contain FILE:", html.contains("FILE:"))
        assertFalse("Must not contain SEVERITY:", html.contains("SEVERITY:"))
        assertFalse("Must not contain SFI_PILLAR:", html.contains("SFI_PILLAR:"))
        assertFalse("Must not contain SUGGESTED_CODE:", html.contains("SUGGESTED_CODE:"))
        
        // The human-readable parts should still appear
        assertTrue("Must contain header", html.contains("Code Review"))
        assertTrue("Must contain analysis text", html.contains("Some more analysis text"))
    }

    @Test
    fun `test END TO END REVIEW_DATA wrapped content is filtered out`() {
        // Complete REVIEW_DATA block should be filtered
        val llmOutput = """
## Security Review

<!-- REVIEW_DATA
[ISSUE]
FILE: /src/UserService.cs
LINE: 45
SEVERITY: critical
COMMENT: SQL Injection vulnerability
SUGGESTED_CODE: Use parameterized queries
[/ISSUE]
REVIEW_DATA -->

### Summary
Found 1 critical issue.
"""
        val html = convertMarkdownToHtml(llmOutput)
        
        // REVIEW_DATA content must NOT appear
        assertFalse("Must not contain REVIEW_DATA", html.contains("REVIEW_DATA"))
        assertFalse("Must not contain [ISSUE]", html.contains("[ISSUE]"))
        assertFalse("Must not contain FILE:", html.contains("FILE:"))
        
        // Human-readable parts should appear
        assertTrue("Must contain header", html.contains("Security Review"))
        assertTrue("Must contain summary", html.contains("Found 1 critical issue"))
    }
}
