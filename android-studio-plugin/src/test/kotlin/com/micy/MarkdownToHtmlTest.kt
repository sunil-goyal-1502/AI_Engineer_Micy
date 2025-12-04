package com.micy

import org.junit.Assert.*
import org.junit.Test

/**
 * Tests for Markdown to HTML conversion
 * Ensures ASCII diagrams, code blocks, and other formatting are preserved correctly
 * 
 * Run with: ./gradlew test
 */
class MarkdownToHtmlTest {

    // ============================================================
    // MARKDOWN TO HTML CONVERSION LOGIC
    // Copy of the relevant logic from MarkdownViewer.kt for testing
    // ============================================================
    
    private fun convertMarkdownToHtml(markdown: String): String {
        if (markdown.isBlank()) return ""
        
        var html = markdown
        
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
        
        // Restore mermaid blocks - escape HTML entities in content so they're preserved as text
        // This is critical because mermaid syntax like A["text<br/>more"] contains HTML-like tags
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
        
        // Restore code blocks with proper escaping inside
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
        
        // Headers
        html = html.replace(Regex("^#### (.+)$", RegexOption.MULTILINE), "<h4>$1</h4>")
        html = html.replace(Regex("^### (.+)$", RegexOption.MULTILINE), "<h3>$1</h3>")
        html = html.replace(Regex("^## (.+)$", RegexOption.MULTILINE), "<h2>$1</h2>")
        html = html.replace(Regex("^# (.+)$", RegexOption.MULTILINE), "<h1>$1</h1>")
        
        // Bold
        html = html.replace(Regex("\\*\\*(.+?)\\*\\*"), "<strong>$1</strong>")
        
        // Blockquotes
        html = html.replace(Regex("^&gt; (.+)$", RegexOption.MULTILINE)) { 
            "<blockquote>${it.groupValues[1]}</blockquote>"
        }
        
        // Paragraphs - but NOT inside pre/code blocks
        // First, extract pre blocks to protect them from paragraph processing
        val preBlocks = mutableListOf<String>()
        html = html.replace(Regex("<pre><code[^>]*>[\\s\\S]*?</code></pre>")) { match ->
            preBlocks.add(match.value)
            "XXXPREBLOCKXXX${preBlocks.size - 1}XXXENDXXX"
        }
        
        // Now apply paragraph wrapping to remaining content
        html = html.replace(Regex("\n\n+"), "</p><p>")
        html = "<p>$html</p>"
        
        // Restore pre blocks
        for ((index, preBlock) in preBlocks.withIndex()) {
            html = html.replace("XXXPREBLOCKXXX${index}XXXENDXXX", preBlock)
        }
        
        // Clean up empty paragraphs and fix block elements
        html = html.replace("<p></p>", "")
        html = html.replace(Regex("<p>\\s*<(h[1-6]|hr|pre|ul|ol|table|blockquote|div)"), "<$1")
        html = html.replace(Regex("</(h[1-6]|hr|pre|ul|ol|table|blockquote|div)>\\s*</p>"), "</$1>")
        
        return html
    }

    // ============================================================
    // TEST: ASCII Diagram Preservation in Code Blocks
    // ============================================================
    
    @Test
    fun `test ASCII diagram is preserved as single code block`() {
        val asciiDiagram = """
## ASCII DIAGRAM:

```
+----------------------------------+
| EmailPersonalizationEval         |
| JobProcessor.cs [MOD]            |
+----------------------------------+
| + HandleJobAsync()*              |
| + ShouldExecute()                |
| - _personaStorageService*        |
| - _testSetStorageService*        |
+----------------------------------+
         |                    |
         | mod                | mod
         | calls              | calls
         v                    v
+-------------------+  +-------------------+
| PersonaStorage    |  | TestSetStorage    |
| Service.cs [MOD]  |  | Service.cs [MOD]  |
+-------------------+  +-------------------+
```
"""
        val html = convertMarkdownToHtml(asciiDiagram)
        
        // Should contain exactly ONE pre/code block
        val preCount = Regex("<pre>").findAll(html).count()
        assertEquals("Should have exactly 1 pre block", 1, preCount)
        
        // The code block should contain the full ASCII diagram with newlines preserved
        assertTrue("Should contain the box top", html.contains("+----------------------------------+"))
        assertTrue("Should contain file name", html.contains("EmailPersonalizationEval"))
        assertTrue("Should contain method name", html.contains("HandleJobAsync"))
        assertTrue("Should contain connection lines", html.contains("| mod"))
        
        // Verify the structure is inside a single pre>code block
        val codeBlockMatch = Regex("<pre><code>([\\s\\S]*?)</code></pre>").find(html)
        assertNotNull("Should find a code block", codeBlockMatch)
        
        val codeContent = codeBlockMatch!!.groupValues[1]
        assertTrue("Code block should contain full diagram", codeContent.contains("+----------------------------------+"))
        assertTrue("Code block should contain multi-line content", codeContent.contains("\n"))
        assertTrue("Code block should contain vertical pipes", codeContent.contains("|"))
    }

    @Test
    fun `test multi-line code block newlines are not converted to paragraphs`() {
        val codeBlock = """
```csharp
public class Example
{
    public void Method1()
    {
        // Line 1
    }

    public void Method2()
    {
        // Line 2
    }
}
```
"""
        val html = convertMarkdownToHtml(codeBlock)
        
        // Should NOT contain </p><p> inside the code block
        val codeBlockMatch = Regex("<pre><code[^>]*>([\\s\\S]*?)</code></pre>").find(html)
        assertNotNull("Should find a code block", codeBlockMatch)
        
        val codeContent = codeBlockMatch!!.groupValues[1]
        assertFalse("Code block should NOT contain paragraph tags", codeContent.contains("</p><p>"))
        assertFalse("Code block should NOT contain <p>", codeContent.contains("<p>"))
        
        // But should preserve the blank line between methods (as newlines)
        assertTrue("Should contain Method1", codeContent.contains("Method1"))
        assertTrue("Should contain Method2", codeContent.contains("Method2"))
    }

    @Test
    fun `test ASCII diagram with arrows preserved`() {
        val asciiWithArrows = """
```
+--------+     +--------+
| File A |---->| File B |
+--------+     +--------+
    |              ^
    |              |
    v              |
+--------+         |
| File C |---------+
+--------+
```
"""
        val html = convertMarkdownToHtml(asciiWithArrows)
        
        val codeBlockMatch = Regex("<pre><code>([\\s\\S]*?)</code></pre>").find(html)
        assertNotNull("Should find a code block", codeBlockMatch)
        
        val codeContent = codeBlockMatch!!.groupValues[1]
        // Arrows should be HTML-escaped but present
        assertTrue("Should contain escaped arrows", codeContent.contains("----&gt;") || codeContent.contains("---->"))
        assertTrue("Should contain vertical arrow", codeContent.contains("v"))
        assertTrue("Should contain File A", codeContent.contains("File A"))
        assertTrue("Should contain File B", codeContent.contains("File B"))
        assertTrue("Should contain File C", codeContent.contains("File C"))
    }

    @Test
    fun `test mermaid diagram is converted to div`() {
        val mermaidDiagram = """
```mermaid
flowchart TD
    A[Start] --> B[Process]
    B --> C[End]
```
"""
        val html = convertMarkdownToHtml(mermaidDiagram)
        
        // Should contain a mermaid div, not a pre/code block
        assertTrue("Should contain mermaid div", html.contains("<div class=\"mermaid\">"))
        assertTrue("Should contain flowchart", html.contains("flowchart TD"))
        assertTrue("Should contain nodes", html.contains("A[Start]"))
        // Arrows are escaped as &gt; in HTML for preservation
        assertTrue("Should contain escaped arrows", html.contains("--&gt;"))
        
        // Should NOT be in a pre/code block
        assertFalse("Should NOT contain mermaid in pre", html.contains("<pre><code>flowchart"))
    }

    @Test
    fun `test mixed content with ASCII diagram and text`() {
        val mixedContent = """
## Call Flow Diagram

Here is the diagram showing the relationships:

```
+--------+
| File A |
+--------+
```

And here is some explanation text after the diagram.
"""
        val html = convertMarkdownToHtml(mixedContent)
        
        // Should have header
        assertTrue("Should have h2 header", html.contains("<h2>Call Flow Diagram</h2>"))
        
        // Should have code block with ASCII
        assertTrue("Should contain pre block", html.contains("<pre><code>"))
        assertTrue("Should contain File A", html.contains("File A"))
        
        // Text should be in paragraphs, not affecting the code block
        assertTrue("Should contain explanation text", html.contains("explanation text"))
    }

    @Test
    fun `test code block with language tag preserves formatting`() {
        val typescriptCode = """
```typescript
function calculateSum(a: number, b: number): number {
    // Add two numbers
    const result = a + b;
    
    // Return the result
    return result;
}
```
"""
        val html = convertMarkdownToHtml(typescriptCode)
        
        // Should have language class
        assertTrue("Should have typescript language class", html.contains("class=\"language-typescript\""))
        
        // Should preserve blank lines as newlines
        val codeBlockMatch = Regex("<pre><code[^>]*>([\\s\\S]*?)</code></pre>").find(html)
        assertNotNull("Should find a code block", codeBlockMatch)
        
        val codeContent = codeBlockMatch!!.groupValues[1]
        assertFalse("Should NOT have paragraph tags in code", codeContent.contains("<p>"))
        assertTrue("Should contain function definition", codeContent.contains("function calculateSum"))
        assertTrue("Should contain return statement", codeContent.contains("return result"))
    }

    @Test
    fun `test paragraphs are created outside code blocks`() {
        val textWithParagraphs = """
First paragraph here.

Second paragraph here.

Third paragraph here.
"""
        val html = convertMarkdownToHtml(textWithParagraphs)
        
        // Should have paragraph tags
        assertTrue("Should contain paragraph tags", html.contains("<p>"))
        assertTrue("Should contain closing paragraph tags", html.contains("</p>"))
        
        // All paragraphs should be present
        assertTrue("Should contain first paragraph", html.contains("First paragraph"))
        assertTrue("Should contain second paragraph", html.contains("Second paragraph"))
        assertTrue("Should contain third paragraph", html.contains("Third paragraph"))
    }

    @Test
    fun `test complex ASCII diagram with all box characters`() {
        val complexDiagram = """
```
+----------------------------------+
| EmailPersonalizationEval         |
| JobProcessor.cs [MOD]            |
+----------------------------------+
| + HandleJobAsync()*              |
| + ShouldExecute()                |
| - _personaStorageService*        |
| - _testSetStorageService*        |
+----------------------------------+
         |                    |
         | mod                | mod
         | calls              | calls
         v                    v
+-------------------+  +-------------------+
| PersonaStorage    |  | TestSetStorage    |
| Service.cs [MOD]  |  | Service.cs [MOD]  |
+-------------------+  +-------------------+
| + GetPersonasAsync|  | + GetTestSetAsync |
| + UpsertPersonas* |  | + UpsertTestSet*  |
+-------------------+  +-------------------+
         |                    |
         |                    |
         +--------+-----------+
                  |
                  | uses
                  v
+----------------------------------+
| EmailPersonalizationEntity       |
| GatewayAccessor.cs [MOD]         |
+----------------------------------+
| + GetEntitiesAsync()*            |
| + UpsertEntitiesAsync()*         |
+----------------------------------+
                  |
                  | uses
                  v
+----------------------------------+
| SdsStorageClient.cs [MOD]        |
+----------------------------------+
| + GetEntitiesFromStorage()       |
| + UpsertEntityInStorage()        |
+----------------------------------+
                  |
                  | returns
                  v
+----------------------------------+
| EmailPersonalizationStorage      |
| Entity.cs [MOD]                  |
+----------------------------------+
| + Id                             |
| + Content                        |
| + TTL                            |
| + SystemExpirationDateTime*      |
+----------------------------------+
```
"""
        val html = convertMarkdownToHtml(complexDiagram)
        
        // Should have exactly ONE pre block
        val preCount = Regex("<pre>").findAll(html).count()
        assertEquals("Should have exactly 1 pre block for entire diagram", 1, preCount)
        
        // Verify the entire diagram is in one code block
        val codeBlockMatch = Regex("<pre><code>([\\s\\S]*?)</code></pre>").find(html)
        assertNotNull("Should find a code block", codeBlockMatch)
        
        val codeContent = codeBlockMatch!!.groupValues[1]
        
        // All components should be in the same code block
        assertTrue("Should contain EmailPersonalizationEval", codeContent.contains("EmailPersonalizationEval"))
        assertTrue("Should contain PersonaStorage", codeContent.contains("PersonaStorage"))
        assertTrue("Should contain TestSetStorage", codeContent.contains("TestSetStorage"))
        assertTrue("Should contain GatewayAccessor", codeContent.contains("GatewayAccessor"))
        assertTrue("Should contain SdsStorageClient", codeContent.contains("SdsStorageClient"))
        assertTrue("Should contain EmailPersonalizationStorage", codeContent.contains("EmailPersonalizationStorage"))
        
        // Should NOT have been split into multiple code blocks
        assertFalse("Should NOT contain paragraph tags in code", codeContent.contains("<p>"))
        assertFalse("Should NOT contain </p><p> in code", codeContent.contains("</p><p>"))
    }

    @Test
    fun `test blank lines in code block are preserved as newlines`() {
        val codeWithBlankLines = """
```
Line 1

Line 2


Line 3
```
"""
        val html = convertMarkdownToHtml(codeWithBlankLines)
        
        val codeBlockMatch = Regex("<pre><code>([\\s\\S]*?)</code></pre>").find(html)
        assertNotNull("Should find a code block", codeBlockMatch)
        
        val codeContent = codeBlockMatch!!.groupValues[1]
        
        // Should contain the lines
        assertTrue("Should contain Line 1", codeContent.contains("Line 1"))
        assertTrue("Should contain Line 2", codeContent.contains("Line 2"))
        assertTrue("Should contain Line 3", codeContent.contains("Line 3"))
        
        // Blank lines should be preserved as newlines, NOT converted to paragraphs
        assertFalse("Should NOT contain paragraph breaks", codeContent.contains("</p><p>"))
        
        // The newlines should still be there
        assertTrue("Should contain multiple newlines", codeContent.contains("\n"))
    }
    
    // ============================================================
    // DEBUG TEST: Trace exact LLM output processing
    // ============================================================
    
    @Test
    fun `DEBUG test exact LLM output processing`() {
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
         |                    |
         | mod                | mod
         v                    v
+-------------------+  +-------------------+
| PersonaStorage    |  | TestSetStorage    |
| Service.cs [MOD]  |  | Service.cs [MOD]  |
+-------------------+  +-------------------+
```

## MERMAID DIAGRAM:

```mermaid
flowchart TD
    A["File1"]
    B["File2"]
    A --> B
```
"""
        
        println("=== INPUT ===")
        println("Backtick count: ${llmOutput.count { it == '`' }}")
        println("Triple backtick matches: ${Regex("```").findAll(llmOutput).count()}")
        
        // Step-by-step trace
        var html = llmOutput
        val mermaidBlocks = mutableListOf<String>()
        val codeBlocks = mutableListOf<Pair<String, String>>()
        
        // Step 1: Extract mermaid blocks
        html = html.replace(Regex("```mermaid\\s*([\\s\\S]*?)```", RegexOption.IGNORE_CASE)) { match ->
            mermaidBlocks.add(match.groupValues[1].trim())
            "%%MERMAID_PLACEHOLDER_${mermaidBlocks.size - 1}%%"
        }
        println("\n=== AFTER MERMAID EXTRACTION ===")
        println("Mermaid blocks found: ${mermaidBlocks.size}")
        println("Remaining triple backticks: ${Regex("```").findAll(html).count()}")
        
        // Step 2: Extract code blocks with language
        html = html.replace(Regex("```(\\w+)\\s*([\\s\\S]*?)```")) { match ->
            codeBlocks.add(Pair(match.groupValues[1], match.groupValues[2]))
            "%%CODE_PLACEHOLDER_${codeBlocks.size - 1}%%"
        }
        println("\n=== AFTER LANGUAGE CODE EXTRACTION ===")
        println("Code blocks with language: ${codeBlocks.size}")
        println("Remaining triple backticks: ${Regex("```").findAll(html).count()}")
        
        // Step 3: Extract code blocks without language  
        html = html.replace(Regex("```\\s*([\\s\\S]*?)```")) { match ->
            codeBlocks.add(Pair("", match.groupValues[1]))
            "%%CODE_PLACEHOLDER_${codeBlocks.size - 1}%%"
        }
        println("\n=== AFTER NO-LANGUAGE CODE EXTRACTION ===")
        println("Total code blocks: ${codeBlocks.size}")
        println("Remaining triple backticks: ${Regex("```").findAll(html).count()}")
        
        println("\n=== HTML AFTER EXTRACTIONS ===")
        println(html)
        
        println("\n=== CODE BLOCKS EXTRACTED ===")
        codeBlocks.forEachIndexed { i, (lang, code) ->
            println("Block $i (lang='$lang'):")
            println(code.take(200))
            println("---")
        }
        
        // Now convert to full HTML
        val fullHtml = convertMarkdownToHtml(llmOutput)
        
        println("\n=== FINAL HTML ===")
        println("Pre block count: ${Regex("<pre>").findAll(fullHtml).count()}")
        println("Table count: ${Regex("<table>").findAll(fullHtml).count()}")
        println(fullHtml)
        
        // Assertions
        assertEquals("Should have exactly 1 mermaid block", 1, mermaidBlocks.size)
        assertEquals("Should have exactly 1 code block (ASCII)", 1, codeBlocks.size)
        assertEquals("Should have 0 remaining backticks", 0, Regex("```").findAll(html).count())
        
        // Final HTML checks
        assertTrue("Final HTML should have <pre> blocks", fullHtml.contains("<pre>"))
        assertFalse("Final HTML should NOT have <table> for ASCII diagram", fullHtml.contains("<table>"))
    }
}
