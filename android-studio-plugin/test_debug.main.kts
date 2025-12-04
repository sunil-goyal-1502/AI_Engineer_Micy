import java.util.regex.Pattern

fun main() {
    val input = """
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
    println("Backtick count: ${input.count { it == '`' }}")
    println("Triple backtick matches: ${Regex("```").findAll(input).count()}")
    
    // Step 1: Extract mermaid blocks
    var html = input
    val mermaidBlocks = mutableListOf<String>()
    html = html.replace(Regex("```mermaid\\s*([\\s\\S]*?)```", RegexOption.IGNORE_CASE)) { match ->
        mermaidBlocks.add(match.groupValues[1].trim())
        "%%MERMAID_PLACEHOLDER_${mermaidBlocks.size - 1}%%"
    }
    println("\n=== AFTER MERMAID EXTRACTION ===")
    println("Mermaid blocks found: ${mermaidBlocks.size}")
    
    // Step 2: Extract code blocks with language
    val codeBlocks = mutableListOf<Pair<String, String>>()
    html = html.replace(Regex("```(\\w+)\\s*([\\s\\S]*?)```")) { match ->
        codeBlocks.add(Pair(match.groupValues[1], match.groupValues[2]))
        "%%CODE_PLACEHOLDER_${codeBlocks.size - 1}%%"
    }
    println("Code blocks with language: ${codeBlocks.size}")
    
    // Step 3: Extract code blocks without language
    html = html.replace(Regex("```\\s*([\\s\\S]*?)```")) { match ->
        codeBlocks.add(Pair("", match.groupValues[1]))
        "%%CODE_PLACEHOLDER_${codeBlocks.size - 1}%%"
    }
    println("Total code blocks: ${codeBlocks.size}")
    
    println("\n=== AFTER ALL EXTRACTIONS ===")
    println(html)
    
    println("\n=== CODE BLOCKS CONTENT ===")
    codeBlocks.forEachIndexed { i, (lang, code) ->
        println("Block $i (lang='$lang'): ${code.take(50)}...")
    }
}

main()
