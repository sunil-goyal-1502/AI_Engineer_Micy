fun main() {
    val sampleOutput = """
<!-- REVIEW_DATA
[ISSUE]
FILE: /src/services/Core/AIHubMTProcessor/JobProcessors/EmailPersonalizationEvalJobProcessor.cs
LINE: 176
SEVERITY: warning
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT:  DUPLICATE CODE DETECTED: The TTL update try-catch blocks for personas (lines 176-187) and test set (lines 190-201) are nearly identical (~12 lines each). Violates DRY principle.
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
        _logger.LogInformation("Successfully updated {EntityName} with TTL {TTLDays} days", entityName, ttlDays);
        return true;
    }
    catch (Exception ex)
    {
        _logger.LogError(ex, "Failed to update {EntityName} with TTL {TTLDays} days", entityName, ttlDays);
        return false;
    }
}

// Usage in ExecuteOneTimeTTLUpdatesAsync:
bool personaSuccess = await ExecuteTTLUpdateWithLoggingAsync(
    "personas",
    _personaStorageService.UpdatePersonasWithTTLAsync,
    currentTTLDays);

bool testSetSuccess = await ExecuteTTLUpdateWithLoggingAsync(
    "test set",
    _testSetStorageService.UpdateTestSetWithTTLAsync,
    currentTTLDays);
[/ISSUE]
[ISSUE]
FILE: /src/services/EntityGateway/EmailPersonalization/Models/EmailPersonalizationSystemInfo.cs
LINE: 106
SEVERITY: suggestion
SFI_PILLAR: NONE
SFI_PRINCIPLE: NONE
COMMENT: Copy constructor manually copies each property which is error-prone. Consider adding a CopyPropertiesFrom helper method that can be reused and is easier to maintain when new properties are added.
SUGGESTED_CODE:
public EmailPersonalizationSystemInfo(EmailPersonalizationSystemInfo other)
    : this(other?.SystemInfoId ?? throw new ArgumentNullException(nameof(other)))
{
    ArgumentNullException.ThrowIfNull(other);
    CopyPropertiesFrom(other);
}

public void CopyPropertiesFrom(EmailPersonalizationSystemInfo other)
{
    ArgumentNullException.ThrowIfNull(other);
    
    OfflineEvalStartTime = other.OfflineEvalStartTime;
    OfflineEvalCompletionTime = other.OfflineEvalCompletionTime;
    OfflineEvalStatus = other.OfflineEvalStatus;
    OfflineEvalConsent = other.OfflineEvalConsent;
    OfflineEvalConsentAt = other.OfflineEvalConsentAt;
    ShareOfflineEvalResultConsent = other.ShareOfflineEvalResultConsent;
    OfflinePersonaGenerationCompletionTime = other.OfflinePersonaGenerationCompletionTime;
    OfflineEvalLastCompletedIndex = other.OfflineEvalLastCompletedIndex;
    LastEvaluationVersion = other.LastEvaluationVersion;
    EvaluationReportUploaded = other.EvaluationReportUploaded;
    LastTTLDays = other.LastTTLDays;
}
[/ISSUE]
REVIEW_DATA -->
"""

    val issueBlockRegex = Regex("""\[ISSUE\]\s*([\s\S]*?)\s*\[/ISSUE\]""", RegexOption.IGNORE_CASE)
    
    val matches = issueBlockRegex.findAll(sampleOutput)
    
    println("=== Found ${matches.count()} issue blocks ===\n")
    
    issueBlockRegex.findAll(sampleOutput).forEachIndexed { index, matchResult ->
        val content = matchResult.groupValues[1]
        
        println("--- Issue ${index + 1} ---")
        
        // Parse fields using updated regex
        val file = Regex("""FILE:\s*([^\n]+)""", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.trim() ?: "Unknown"
        val line = Regex("""LINE:\s*(\d+)""", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.trim() ?: "?"
        val severity = Regex("""SEVERITY:\s*(critical|warning|suggestion)""", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.lowercase() ?: "suggestion"
        val sfiPillar = Regex("""SFI_PILLAR:\s*([^\n]+)""", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.trim() ?: "NONE"
        val sfiPrinciple = Regex("""SFI_PRINCIPLE:\s*([^\n]+)""", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.trim() ?: "NONE"
        val comment = Regex("""COMMENT:\s*([\s\S]*?)(?=\nSUGGESTED_CODE:|$)""", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.trim() ?: ""
        val suggestedCode = Regex("""SUGGESTED_CODE:\s*\n?([\s\S]*)""", RegexOption.IGNORE_CASE).find(content)?.groupValues?.get(1)?.trim() ?: "NONE"
        
        println("FILE: $file")
        println("LINE: $line")
        println("SEVERITY: $severity")
        println("SFI_PILLAR: $sfiPillar")
        println("SFI_PRINCIPLE: $sfiPrinciple")
        println("COMMENT: $comment")
        println("SUGGESTED_CODE length: ${suggestedCode.length} chars")
        println("SUGGESTED_CODE (first 200 chars): ${suggestedCode.take(200)}...")
        println()
    }
}

main()
