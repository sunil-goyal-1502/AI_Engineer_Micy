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
}
