package com.micy.toolwindow

import com.intellij.ide.BrowserUtil
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.DialogWrapper
import com.intellij.ui.jcef.JBCefApp
import com.intellij.ui.jcef.JBCefBrowser
import com.intellij.util.ui.JBUI
import java.awt.*
import java.io.File
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import javax.swing.*

/**
 * Markdown viewer using JCEF (Chromium Embedded Framework)
 * with popup window support and proper HTML rendering.
 * 
 * Features:
 * - Uses JCEF (Chromium) for perfect HTML/CSS rendering
 * - "New Window" button to open in resizable dialog
 * - "Browser" button to open in system browser
 * - No JEditorPane fallback (which has bugs)
 * - Throttled rendering to prevent UI hangs during streaming
 */
class MarkdownViewer(private val project: Project? = null) {
    
    private val mainPanel = JPanel(BorderLayout())
    private var browser: JBCefBrowser? = null
    private val contentBuilder = StringBuilder()
    private var progressMessage: String? = null
    private var lastRenderedHtml: String = ""
    private var isJcefAvailable = false
    private var isInitialLoadComplete = false
    
    // Throttling for streaming updates - prevents UI hangs
    private val lastRenderTime = AtomicLong(0)
    private val renderPending = AtomicBoolean(false)
    private val RENDER_THROTTLE_MS = 100L  // Max 10 renders per second during streaming
    
    // Track open popup dialogs for live updates
    private val openPopupDialogs = mutableListOf<ReviewPopupDialog>()
    
    val component: JComponent
        get() = mainPanel
    
    init {
        mainPanel.background = Color(30, 30, 30)
        mainPanel.minimumSize = Dimension(300, 200)
        mainPanel.preferredSize = Dimension(800, 600)
        
        setupBrowser()
    }
    
    private fun setupBrowser() {
        try {
            if (JBCefApp.isSupported()) {
                browser = JBCefBrowser().apply {
                    component.background = Color(30, 30, 30)
                }
                mainPanel.add(browser!!.component, BorderLayout.CENTER)
                isJcefAvailable = true
                
                // Add toolbar with action buttons
                val toolbar = createToolbar()
                mainPanel.add(toolbar, BorderLayout.NORTH)
                
                renderContent()
            } else {
                showJcefNotAvailableMessage()
            }
        } catch (e: Exception) {
            e.printStackTrace()
            showJcefNotAvailableMessage()
        }
    }
    
    private fun createToolbar(): JPanel {
        val toolbar = JPanel(FlowLayout(FlowLayout.RIGHT, 4, 2))
        toolbar.background = Color(37, 37, 38)
        toolbar.border = BorderFactory.createMatteBorder(0, 0, 1, 0, Color(60, 60, 60))
        
        val openInWindowButton = JButton("⧉ New Window").apply {
            font = Font("Segoe UI", Font.PLAIN, 11)
            foreground = Color(200, 200, 200)
            background = Color(50, 50, 50)
            border = BorderFactory.createCompoundBorder(
                BorderFactory.createLineBorder(Color(80, 80, 80)),
                BorderFactory.createEmptyBorder(2, 8, 2, 8)
            )
            isFocusPainted = false
            cursor = Cursor.getPredefinedCursor(Cursor.HAND_CURSOR)
            toolTipText = "Open review in a new resizable window"
            addActionListener { openInNewWindow() }
        }
        
        val openInBrowserButton = JButton("🌐 Browser").apply {
            font = Font("Segoe UI", Font.PLAIN, 11)
            foreground = Color(200, 200, 200)
            background = Color(50, 50, 50)
            border = BorderFactory.createCompoundBorder(
                BorderFactory.createLineBorder(Color(80, 80, 80)),
                BorderFactory.createEmptyBorder(2, 8, 2, 8)
            )
            isFocusPainted = false
            cursor = Cursor.getPredefinedCursor(Cursor.HAND_CURSOR)
            toolTipText = "Open in system browser"
            addActionListener { openInBrowser() }
        }
        
        toolbar.add(openInWindowButton)
        toolbar.add(openInBrowserButton)
        
        return toolbar
    }
    
    private fun showJcefNotAvailableMessage() {
        isJcefAvailable = false
        
        val messagePanel = JPanel(BorderLayout())
        messagePanel.background = Color(30, 30, 30)
        messagePanel.border = JBUI.Borders.empty(20)
        
        val label = JLabel("""
            <html>
            <body style='color:#d4d4d4;font-family:Segoe UI;text-align:center;'>
                <h2 style='color:#569cd6;'>JCEF Not Available</h2>
                <p>The embedded browser (JCEF) is not available in this IDE.</p>
                <p>Click the button below to view reviews in your system browser:</p>
            </body>
            </html>
        """.trimIndent())
        label.horizontalAlignment = SwingConstants.CENTER
        
        val buttonPanel = JPanel(FlowLayout(FlowLayout.CENTER, 10, 10))
        buttonPanel.background = Color(30, 30, 30)
        
        val browserButton = JButton("🌐 Open in System Browser").apply {
            font = Font("Segoe UI", Font.PLAIN, 12)
            addActionListener { openInBrowser() }
        }
        
        buttonPanel.add(browserButton)
        
        messagePanel.add(label, BorderLayout.CENTER)
        messagePanel.add(buttonPanel, BorderLayout.SOUTH)
        
        mainPanel.add(messagePanel, BorderLayout.CENTER)
    }
    
    /**
     * Open the current content in a new detached dialog window
     * The dialog will receive live updates as content streams in
     */
    fun openInNewWindow() {
        ApplicationManager.getApplication().invokeLater {
            val dialog = ReviewPopupDialog(project, lastRenderedHtml, "Micy Code Review")
            openPopupDialogs.add(dialog)
            dialog.show()
        }
    }
    
    /**
     * Open the current content in the system browser
     */
    fun openInBrowser() {
        try {
            val tempFile = File.createTempFile("micy_review_", ".html")
            tempFile.deleteOnExit()
            tempFile.writeText(lastRenderedHtml)
            BrowserUtil.browse(tempFile.toURI())
        } catch (e: Exception) {
            e.printStackTrace()
        }
    }
    
    fun setContent(markdown: String) {
        contentBuilder.clear()
        contentBuilder.append(markdown)
        isInitialLoadComplete = false  // Reset for fresh content
        renderContent()
    }
    
    fun appendMarkdown(markdown: String) {
        contentBuilder.append(markdown)
        renderContent()
    }
    
    fun appendLine(text: String = "") {
        contentBuilder.appendLine(text)
        renderContent()
    }
    
    fun appendHeading(text: String, level: Int = 1) {
        contentBuilder.appendLine()
        contentBuilder.appendLine("#".repeat(level) + " $text")
        contentBuilder.appendLine()
        renderContent()
    }
    
    fun appendHorizontalRule() {
        contentBuilder.appendLine()
        contentBuilder.appendLine("---")
        contentBuilder.appendLine()
        renderContent()
    }
    
    fun showProgress(message: String, icon: String = "⏳") {
        progressMessage = "$icon $message"
        renderContent()
    }
    
    fun hideProgress() {
        progressMessage = null
        renderContentThrottled(forceImmediate = true)
    }
    
    fun clear() {
        contentBuilder.clear()
        progressMessage = null
        isInitialLoadComplete = false  // Reset so next render does full load
        renderContentThrottled(forceImmediate = true)
    }
    
    /**
     * Throttled render to prevent UI hangs during streaming.
     * During streaming, renders are limited to 10/second max.
     * Force immediate render for user actions like clear/hide.
     */
    private fun renderContentThrottled(forceImmediate: Boolean = false) {
        val now = System.currentTimeMillis()
        val timeSinceLastRender = now - lastRenderTime.get()
        
        if (forceImmediate || timeSinceLastRender >= RENDER_THROTTLE_MS) {
            // Render immediately
            lastRenderTime.set(now)
            renderPending.set(false)
            doRender()
        } else if (!renderPending.getAndSet(true)) {
            // Schedule a delayed render
            val delay = RENDER_THROTTLE_MS - timeSinceLastRender
            Timer(delay.toInt()) {
                renderPending.set(false)
                lastRenderTime.set(System.currentTimeMillis())
                doRender()
            }.apply {
                isRepeats = false
                start()
            }
        }
        // If render already pending, skip this update (will be included in pending render)
    }
    
    private fun renderContent() {
        // Default to throttled rendering
        renderContentThrottled(forceImmediate = false)
    }
    
    private fun doRender() {
        val progressHtml = if (progressMessage != null) {
            """<div class="progress">$progressMessage</div>"""
        } else ""
        
        val markdown = contentBuilder.toString()
        val htmlContent = if (markdown.isBlank()) {
            "<p class='muted'>No content yet.</p>"
        } else {
            convertMarkdownToHtml(markdown)
        }
        
        // DEBUG: Log both raw markdown and generated HTML to a file for inspection
        try {
            val debugFile = java.io.File(System.getProperty("user.home"), "micy_html_debug.log")
            if (markdown.contains("ASCII DIAGRAM") || markdown.contains("+---")) {
                debugFile.appendText("\n\n=== DEBUG (${java.time.LocalDateTime.now()}) ===\n")
                debugFile.appendText("--- RAW MARKDOWN (first 3000 chars) ---\n")
                debugFile.appendText(markdown.take(3000))
                debugFile.appendText("\n--- BACKTICK COUNT: ${markdown.count { it == '`' }} ---\n")
                debugFile.appendText("--- TRIPLE BACKTICK MATCHES: ${Regex("```").findAll(markdown).count()} ---\n")
                debugFile.appendText("\n--- HTML OUTPUT ---\n")
                debugFile.appendText("--- Pre block count: ${Regex("<pre>").findAll(htmlContent).count()} ---\n")
                debugFile.appendText("--- Table count: ${Regex("<table>").findAll(htmlContent).count()} ---\n")
                debugFile.appendText(htmlContent.take(3000))
                debugFile.appendText("\n=== END ===\n")
            }
        } catch (e: Exception) { /* ignore */ }
        
        // Build the full HTML for external use (popup, browser export)
        lastRenderedHtml = buildFullHtml(progressHtml, htmlContent)
        
        if (isJcefAvailable && browser != null) {
            SwingUtilities.invokeLater {
                try {
                    if (!isInitialLoadComplete) {
                        // First load - load the full HTML with the shell structure
                        browser?.loadHTML(lastRenderedHtml)
                        isInitialLoadComplete = true
                    } else {
                        // Subsequent updates - use JavaScript to update content in-place
                        // This preserves scroll position
                        updateContentViaJavaScript(progressHtml, htmlContent)
                    }
                } catch (e: Exception) {
                    e.printStackTrace()
                }
            }
        }
        
        // Notify all open popup dialogs of content update
        notifyPopupDialogs()
    }
    
    /**
     * Update content via JavaScript without reloading the page
     * This preserves scroll position and provides smooth updates
     */
    private fun updateContentViaJavaScript(progressHtml: String, htmlContent: String) {
        // Escape content for JavaScript string
        val escapedProgress = escapeForJavaScript(progressHtml)
        val escapedContent = escapeForJavaScript(htmlContent)
        
        val script = """
            (function() {
                // Get current scroll position
                var scrollY = window.scrollY;
                var isAtBottom = (window.innerHeight + window.scrollY) >= (document.body.scrollHeight - 50);
                
                // Update progress section
                var progressEl = document.getElementById('progress-container');
                if (progressEl) {
                    progressEl.innerHTML = '$escapedProgress';
                }
                
                // Update main content
                var contentEl = document.getElementById('content-container');
                if (contentEl) {
                    contentEl.innerHTML = '$escapedContent';
                }
                
                // Re-render mermaid diagrams using Mermaid v10 API - silent error handling with validation
                if (typeof mermaid !== 'undefined' && typeof isMermaidCode === 'function') {
                    try {
                        var mermaidEls = document.querySelectorAll('.mermaid:not([data-processed])');
                        if (mermaidEls.length > 0) {
                            mermaidEls.forEach(function(el, index) {
                                var code = el.textContent.trim();
                                if (code && isMermaidCode(code)) {
                                    mermaid.render('mermaid-js-' + Date.now() + '-' + index, code).then(function(result) {
                                        el.innerHTML = result.svg;
                                        el.setAttribute('data-processed', 'true');
                                    }).catch(function(err) {
                                        el.innerHTML = '<pre style="color:#d4d4d4;background:#252525;padding:10px;border-radius:4px;white-space:pre-wrap;font-size:12px;">' + 
                                            code.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>';
                                        el.setAttribute('data-processed', 'true');
                                    });
                                } else {
                                    if (code) {
                                        el.innerHTML = '<pre style="color:#d4d4d4;background:#252525;padding:10px;border-radius:4px;white-space:pre-wrap;font-size:12px;">' + 
                                            code.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>';
                                    }
                                    el.setAttribute('data-processed', 'true');
                                }
                            });
                        }
                    } catch (e) {}
                }
                
                // If user was at/near bottom, scroll to bottom to show new content
                // Otherwise, maintain their scroll position
                if (isAtBottom) {
                    setTimeout(function() {
                        window.scrollTo(0, document.body.scrollHeight);
                    }, 50);
                } else {
                    window.scrollTo(0, scrollY);
                }
            })();
        """.trimIndent()
        
        browser?.cefBrowser?.executeJavaScript(script, "", 0)
    }
    
    /**
     * Escape string for use in JavaScript
     */
    private fun escapeForJavaScript(str: String): String {
        return str
            .replace("\\", "\\\\")
            .replace("'", "\\'")
            .replace("\"", "\\\"")
            .replace("\n", "\\n")
            .replace("\r", "\\r")
            .replace("\t", "\\t")
    }
    
    /**
     * Scroll the browser to the bottom to show latest content
     * Also triggers mermaid rendering for any new diagrams
     */
    private fun scrollToBottom() {
        browser?.cefBrowser?.executeJavaScript(
            """
            // Render any new mermaid diagrams using Mermaid v10 API - silent error handling with validation
            if (typeof mermaid !== 'undefined' && typeof isMermaidCode === 'function') {
                try {
                    var mermaidEls = document.querySelectorAll('.mermaid:not([data-processed])');
                    mermaidEls.forEach(function(el, index) {
                        var code = el.textContent.trim();
                        if (code && isMermaidCode(code)) {
                            mermaid.render('mermaid-scroll-' + Date.now() + '-' + index, code).then(function(result) {
                                el.innerHTML = result.svg;
                                el.setAttribute('data-processed', 'true');
                            }).catch(function(err) {
                                el.innerHTML = '<pre style="color:#d4d4d4;background:#252525;padding:10px;border-radius:4px;white-space:pre-wrap;font-size:12px;">' + 
                                    code.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>';
                                el.setAttribute('data-processed', 'true');
                            });
                        } else {
                            if (code) {
                                el.innerHTML = '<pre style="color:#d4d4d4;background:#252525;padding:10px;border-radius:4px;white-space:pre-wrap;font-size:12px;">' + 
                                    code.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>';
                            }
                            el.setAttribute('data-processed', 'true');
                        }
                    });
                } catch (e) {}
            }
            // Scroll to bottom
            window.scrollTo(0, document.body.scrollHeight);
            """.trimIndent(),
            "",
            0
        )
    }
    
    /**
     * Notify all open popup dialogs to update their content
     */
    private fun notifyPopupDialogs() {
        // Remove closed dialogs and update open ones
        openPopupDialogs.removeAll { !it.isVisible }
        openPopupDialogs.forEach { dialog ->
            dialog.updateContent(lastRenderedHtml)
        }
    }
    
    private fun buildFullHtml(progressHtml: String, htmlContent: String): String {
        return """
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8">
    <style>
        * {
            box-sizing: border-box;
        }
        
        body {
            font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, sans-serif;
            font-size: 14px;
            line-height: 1.6;
            color: #d4d4d4;
            background-color: #1e1e1e;
            padding: 20px;
            margin: 0;
            word-wrap: break-word;
            overflow-wrap: break-word;
        }
        
        h1, h2, h3, h4, h5, h6 {
            color: #569cd6;
            margin-top: 24px;
            margin-bottom: 12px;
            font-weight: 600;
        }
        
        h1 { 
            font-size: 24px; 
            border-bottom: 1px solid #3c3c3c; 
            padding-bottom: 10px; 
        }
        h2 { font-size: 20px; }
        h3 { font-size: 17px; }
        h4 { font-size: 15px; }
        
        p { margin: 10px 0; }
        
        .muted { color: #808080; }
        
        .progress {
            background: linear-gradient(135deg, #264f78 0%, #1e3a5f 100%);
            padding: 12px 18px;
            margin-bottom: 20px;
            border-radius: 6px;
            color: #ffffff;
            font-weight: 500;
        }
        
        a { 
            color: #4ec9b0; 
            text-decoration: none; 
        }
        a:hover { 
            text-decoration: underline; 
        }
        
        code {
            background-color: #2d2d2d;
            padding: 2px 6px;
            border-radius: 3px;
            font-family: 'Cascadia Code', 'Fira Code', Consolas, Monaco, monospace;
            font-size: 13px;
            color: #ce9178;
            white-space: nowrap;
        }
        
        pre {
            background-color: #1a1a1a;
            padding: 16px;
            border: 1px solid #3c3c3c;
            border-radius: 6px;
            margin: 16px 0;
            overflow-x: auto;
            overflow-y: hidden;
            font-family: 'Cascadia Code', 'Fira Code', Consolas, Monaco, monospace;
            font-size: 13px;
            line-height: 1.5;
            max-width: 100%;
            white-space: pre;
            -webkit-overflow-scrolling: touch;
        }
        
        /* Custom scrollbar for code blocks */
        pre::-webkit-scrollbar {
            height: 8px;
        }
        
        pre::-webkit-scrollbar-track {
            background: #1a1a1a;
            border-radius: 4px;
        }
        
        pre::-webkit-scrollbar-thumb {
            background: #4a4a4a;
            border-radius: 4px;
        }
        
        pre::-webkit-scrollbar-thumb:hover {
            background: #5a5a5a;
        }
        
        pre code {
            background: none;
            padding: 0;
            color: #d4d4d4;
            border-radius: 0;
            white-space: pre;
            display: block;
        }
        
        table {
            border-collapse: collapse;
            width: 100%;
            margin: 16px 0;
            border-radius: 6px;
            overflow: hidden;
        }
        
        th, td {
            border: 1px solid #3c3c3c;
            padding: 10px 14px;
            text-align: left;
        }
        
        th {
            background-color: #2d2d2d;
            font-weight: 600;
            color: #ffffff;
        }
        
        tr:nth-child(even) {
            background-color: #252525;
        }
        
        hr {
            border: none;
            border-top: 1px solid #3c3c3c;
            margin: 24px 0;
        }
        
        ul, ol {
            padding-left: 28px;
            margin: 10px 0;
        }
        
        li { 
            margin: 6px 0; 
        }
        
        blockquote {
            border-left: 4px solid #569cd6;
            margin: 16px 0;
            padding: 12px 16px;
            background-color: #252525;
            border-radius: 0 6px 6px 0;
            color: #b0b0b0;
        }
        
        strong, b { 
            color: #ffffff; 
            font-weight: 600; 
        }
        
        em, i { 
            font-style: italic; 
        }
        
        /* Severity indicators */
        .severity-critical {
            color: #f14c4c;
            font-weight: bold;
        }
        
        .severity-warning {
            color: #cca700;
            font-weight: bold;
        }
        
        .severity-suggestion {
            color: #3794ff;
        }
        
        .severity-success {
            color: #89d185;
        }
        
        /* Score card styling */
        .score-card {
            background: linear-gradient(135deg, #2d2d2d 0%, #252525 100%);
            border: 1px solid #3c3c3c;
            border-radius: 8px;
            padding: 16px;
            margin: 16px 0;
        }
        
        .score-item {
            display: flex;
            justify-content: space-between;
            padding: 8px 0;
            border-bottom: 1px solid #3c3c3c;
        }
        
        .score-item:last-child {
            border-bottom: none;
        }
        
        /* Issue cards */
        .issue-card {
            background-color: #252525;
            border: 1px solid #3c3c3c;
            border-left: 4px solid #3794ff;
            border-radius: 0 6px 6px 0;
            padding: 12px 16px;
            margin: 12px 0;
        }
        
        .issue-card.critical {
            border-left-color: #f14c4c;
        }
        
        .issue-card.warning {
            border-left-color: #cca700;
        }
        
        /* Mermaid diagram styling */
        .mermaid {
            background-color: #1e1e1e;
            padding: 20px;
            border-radius: 8px;
            margin: 16px 0;
            text-align: center;
            overflow-x: auto;
        }
        
        .mermaid svg {
            max-width: 100%;
            height: auto;
        }
        
        /* Hide mermaid error elements */
        .mermaid .error-icon,
        .mermaid .error-text,
        .mermaid[data-error],
        .mermaid-error,
        #d-mermaid-error,
        [id^="mermaid-"] .error,
        .error-container {
            display: none !important;
        }
        
        /* Mermaid dark theme overrides */
        .mermaid .node rect,
        .mermaid .node circle,
        .mermaid .node ellipse,
        .mermaid .node polygon {
            fill: #2d2d2d;
            stroke: #569cd6;
        }
        
        .mermaid .edgeLabel {
            background-color: #1e1e1e;
            color: #d4d4d4;
        }
        
        .mermaid .label {
            color: #d4d4d4;
        }
    </style>
    <!-- Mermaid.js for diagram rendering -->
    <script src="https://cdn.jsdelivr.net/npm/mermaid@10/dist/mermaid.min.js"></script>
    <script>
        // Suppress all mermaid console errors and warnings
        (function() {
            var originalConsoleError = console.error;
            var originalConsoleWarn = console.warn;
            var originalConsoleLog = console.log;
            console.error = function() {
                var args = Array.from(arguments).join(' ');
                if (args.indexOf('mermaid') !== -1 || args.indexOf('Syntax error') !== -1 || args.indexOf('Parse error') !== -1) {
                    return; // Silently ignore mermaid errors
                }
                originalConsoleError.apply(console, arguments);
            };
            console.warn = function() {
                var args = Array.from(arguments).join(' ');
                if (args.indexOf('mermaid') !== -1 || args.indexOf('Syntax error') !== -1) {
                    return; // Silently ignore mermaid warnings
                }
                originalConsoleWarn.apply(console, arguments);
            };
            console.log = function() {
                var args = Array.from(arguments).join(' ');
                if (args.indexOf('Syntax error in text') !== -1 || args.indexOf('mermaid') !== -1) {
                    return; // Silently ignore mermaid logs
                }
                originalConsoleLog.apply(console, arguments);
            };
        })();
        
        // Initialize Mermaid with dark theme - startOnLoad disabled for manual control
        mermaid.initialize({
            startOnLoad: false,
            suppressErrorRendering: true,
            logLevel: 'fatal',
            securityLevel: 'loose',
            theme: 'dark',
            themeVariables: {
                primaryColor: '#2d5a7b',
                primaryTextColor: '#d4d4d4',
                primaryBorderColor: '#569cd6',
                lineColor: '#808080',
                secondaryColor: '#264f78',
                tertiaryColor: '#1e1e1e',
                background: '#1e1e1e',
                mainBkg: '#2d2d2d',
                secondBkg: '#252525',
                border1: '#3c3c3c',
                border2: '#569cd6',
                arrowheadColor: '#d4d4d4',
                fontFamily: 'Segoe UI, -apple-system, BlinkMacSystemFont, sans-serif',
                fontSize: '14px',
                textColor: '#d4d4d4',
                nodeTextColor: '#d4d4d4',
                // Flowchart specific
                nodeBorder: '#569cd6',
                clusterBkg: '#252525',
                clusterBorder: '#3c3c3c',
                defaultLinkColor: '#808080',
                titleColor: '#569cd6',
                edgeLabelBackground: '#1e1e1e',
                // Sequence diagram specific
                actorBorder: '#569cd6',
                actorBkg: '#2d2d2d',
                actorTextColor: '#d4d4d4',
                actorLineColor: '#808080',
                signalColor: '#d4d4d4',
                signalTextColor: '#d4d4d4',
                labelBoxBkgColor: '#2d2d2d',
                labelBoxBorderColor: '#569cd6',
                labelTextColor: '#d4d4d4',
                loopTextColor: '#d4d4d4',
                noteBorderColor: '#569cd6',
                noteBkgColor: '#264f78',
                noteTextColor: '#d4d4d4',
                activationBorderColor: '#569cd6',
                activationBkgColor: '#2d5a7b',
                sequenceNumberColor: '#1e1e1e'
            },
            flowchart: {
                useMaxWidth: true,
                htmlLabels: true,
                curve: 'basis'
            },
            sequence: {
                useMaxWidth: true,
                diagramMarginX: 50,
                diagramMarginY: 10,
                actorMargin: 50,
                width: 150,
                height: 65,
                boxMargin: 10,
                boxTextMargin: 5,
                noteMargin: 10,
                messageMargin: 35
            }
        });
        
        // Validate mermaid syntax before rendering
        function isMermaidCode(code) {
            if (!code || code.length < 10) return false;
            var validStarts = ['flowchart', 'graph', 'sequenceDiagram', 'classDiagram', 'stateDiagram', 'erDiagram', 'gantt', 'pie', 'gitGraph', 'journey', 'mindmap', 'timeline', 'C4Context', 'sankey', 'block'];
            var trimmed = code.trim().toLowerCase();
            for (var i = 0; i < validStarts.length; i++) {
                if (trimmed.startsWith(validStarts[i].toLowerCase())) return true;
            }
            // Also check for subgraph or class definitions that might come first
            if (trimmed.startsWith('subgraph') || trimmed.startsWith('%%')) return true;
            return false;
        }
        
        // Pre-validate mermaid syntax to avoid parse errors
        async function validateAndRenderMermaid(el, code, id) {
            try {
                // Use mermaid.parse to check syntax first (if available)
                if (typeof mermaid.parse === 'function') {
                    await mermaid.parse(code);
                }
                // If parse succeeds, render
                var result = await mermaid.render(id, code);
                el.innerHTML = result.svg;
                el.setAttribute('data-processed', 'true');
            } catch (err) {
                // Silently show as code block
                el.innerHTML = '<pre style="color:#d4d4d4;background:#252525;padding:10px;border-radius:4px;white-space:pre-wrap;font-size:12px;overflow-x:auto;">' + 
                    code.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>';
                el.setAttribute('data-processed', 'true');
            }
        }
        
        // Re-render mermaid diagrams after content update with error handling - silent mode
        function renderMermaid() {
            var mermaidEls = document.querySelectorAll('.mermaid:not([data-processed])');
            mermaidEls.forEach(function(el, index) {
                try {
                    var code = el.textContent.trim();
                    // Only render if it looks like valid mermaid syntax
                    if (code && isMermaidCode(code)) {
                        validateAndRenderMermaid(el, code, 'mermaid-svg-' + Date.now() + '-' + index);
                    } else {
                        // Not valid mermaid - show as pre block
                        if (code) {
                            el.innerHTML = '<pre style="color:#d4d4d4;background:#252525;padding:10px;border-radius:4px;white-space:pre-wrap;font-size:12px;">' + 
                                code.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>';
                        }
                        el.setAttribute('data-processed', 'true');
                    }
                } catch (e) {
                    el.setAttribute('data-processed', 'true'); // Silently mark as processed
                }
            });
        }
        
        // Observe for new mermaid elements
        const observer = new MutationObserver(function(mutations) {
            renderMermaid();
        });
        
        document.addEventListener('DOMContentLoaded', function() {
            observer.observe(document.body, { childList: true, subtree: true });
            renderMermaid();
        });
    </script>
</head>
<body>
    <div id="progress-container">$progressHtml</div>
    <div id="content-container">$htmlContent</div>
</body>
</html>
        """.trimIndent()
    }
    
    private fun convertMarkdownToHtml(markdown: String): String {
        if (markdown.isBlank()) return ""
        
        // Filter out REVIEW_DATA blocks - these are for structured parsing, not display
        // First, remove complete REVIEW_DATA blocks
        var html = markdown.replace(Regex("<!-- REVIEW_DATA[\\s\\S]*?REVIEW_DATA -->"), "")
        
        // Also remove incomplete REVIEW_DATA blocks (streaming case - block started but not ended yet)
        // This prevents showing partial structured data during streaming
        if (html.contains("<!-- REVIEW_DATA") && !html.contains("REVIEW_DATA -->")) {
            html = html.substringBefore("<!-- REVIEW_DATA")
        }
        
        // Also filter out raw [ISSUE]...[/ISSUE] blocks that might appear without REVIEW_DATA wrapper
        // These are structured data blocks that should not be displayed to the user
        html = html.replace(Regex("\\[ISSUE\\][\\s\\S]*?\\[/ISSUE\\]", RegexOption.IGNORE_CASE), "")
        
        // Also remove incomplete [ISSUE] blocks (streaming case - started but not ended)
        if (html.contains("[ISSUE]", ignoreCase = true) && !html.contains("[/ISSUE]", ignoreCase = true)) {
            html = html.substringBefore("[ISSUE]", html.substringBefore("[issue]"))
        }
        
        // Detect and wrap unquoted ASCII diagrams - patterns like +---+ or |  | or -->
        // This runs BEFORE code block extraction to ensure ASCII art is properly wrapped
        html = wrapUnquotedAsciiDiagrams(html)
        
        // First, extract and preserve ALL code blocks before any processing
        val codeBlocks = mutableListOf<Pair<String, String>>() // language, content
        val mermaidBlocks = mutableListOf<String>()
        
        // Extract mermaid blocks first (flexible whitespace handling)
        html = html.replace(Regex("```mermaid\\s*([\\s\\S]*?)```", RegexOption.IGNORE_CASE)) { match ->
            val mermaidContent = match.groupValues[1].trim()
            val sanitizedMermaid = sanitizeMermaidContent(mermaidContent)
            mermaidBlocks.add(sanitizedMermaid)
            "XXXMERMAIDBLOCKXXX${mermaidBlocks.size - 1}XXXENDXXX"
        }
        
        // Extract code blocks with language (flexible - handles with or without newlines)
        html = html.replace(Regex("```(\\w+)\\s*([\\s\\S]*?)```")) { match ->
            val lang = match.groupValues[1]
            val code = match.groupValues[2].trimStart('\n', '\r').trimEnd('\n', '\r')
            codeBlocks.add(Pair(lang, code))
            "XXXCODEBLOCKXXX${codeBlocks.size - 1}XXXENDXXX"
        }
        
        // Extract code blocks without language (including ASCII art) - flexible whitespace
        html = html.replace(Regex("```\\s*([\\s\\S]*?)```")) { match ->
            val code = match.groupValues[1].trimStart('\n', '\r').trimEnd('\n', '\r')
            codeBlocks.add(Pair("", code))
            "XXXCODEBLOCKXXX${codeBlocks.size - 1}XXXENDXXX"
        }
        
        // Now escape HTML to prevent XSS (code blocks are protected as placeholders)
        html = html.replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
        
        // Inline code (but not our placeholders)
        html = html.replace(Regex("`([^`]+)`")) { match ->
            val code = match.groupValues[1]
                .replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
            "<code>$code</code>"
        }
        
        // Headers
        html = html.replace(Regex("^#### (.+)$", RegexOption.MULTILINE), "<h4>$1</h4>")
        html = html.replace(Regex("^### (.+)$", RegexOption.MULTILINE), "<h3>$1</h3>")
        html = html.replace(Regex("^## (.+)$", RegexOption.MULTILINE), "<h2>$1</h2>")
        html = html.replace(Regex("^# (.+)$", RegexOption.MULTILINE), "<h1>$1</h1>")
        
        // Bold
        html = html.replace(Regex("\\*\\*(.+?)\\*\\*"), "<strong>$1</strong>")
        html = html.replace(Regex("__(.+?)__"), "<strong>$1</strong>")
        
        // Italic
        html = html.replace(Regex("(?<!\\*)\\*([^*]+)\\*(?!\\*)"), "<em>$1</em>")
        html = html.replace(Regex("(?<!_)_([^_]+)_(?!_)"), "<em>$1</em>")
        
        // Links
        html = html.replace(Regex("\\[(.+?)\\]\\((.+?)\\)"), "<a href=\"$2\" target=\"_blank\">$1</a>")
        
        // Horizontal rules
        html = html.replace(Regex("^-{3,}$", RegexOption.MULTILINE), "<hr>")
        html = html.replace(Regex("^\\*{3,}$", RegexOption.MULTILINE), "<hr>")
        
        // Tables - BEFORE restoring code blocks (so table detection doesn't see | inside code)
        html = convertTablesToHtml(html)
        
        // Lists - BEFORE restoring code blocks (so list detection doesn't see - inside code)
        html = convertListsToHtml(html)
        
        // NOW restore mermaid blocks as proper mermaid divs (after table/list processing)
        // IMPORTANT: Escape HTML entities in mermaid content so they're preserved as text
        // This is critical because mermaid syntax like A["text<br/>more"] contains HTML-like tags
        // that would be parsed by the browser, but we need them preserved for mermaid.js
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
        
        // NOW restore code blocks with proper escaping inside (after table/list processing)
        for ((index, codeBlock) in codeBlocks.withIndex()) {
            val (lang, code) = codeBlock
            // Escape HTML entities inside the code block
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
        
        // Emoji styling
        html = html.replace("🔴", "<span class='severity-critical'>🔴</span>")
        html = html.replace("🟡", "<span class='severity-warning'>🟡</span>")
        html = html.replace("🔵", "<span class='severity-suggestion'>🔵</span>")
        html = html.replace("🟢", "<span class='severity-success'>🟢</span>")
        html = html.replace("⚠️", "<span class='severity-warning'>⚠️</span>")
        html = html.replace("❌", "<span class='severity-critical'>❌</span>")
        html = html.replace("✅", "<span class='severity-success'>✅</span>")
        
        return html
    }
    
    private fun convertListsToHtml(markdown: String): String {
        val lines = markdown.lines()
        val result = StringBuilder()
        var inUnorderedList = false
        var inOrderedList = false
        
        for (line in lines) {
            // Skip lines that look like ASCII art/diagrams (contain box drawing patterns)
            val isAsciiArt = line.contains("---") || line.contains("+-") || line.contains("-+") ||
                    line.contains("|") || line.contains("-->") || line.contains("<--") ||
                    (line.trimStart().startsWith("+") && line.contains("-"))
            
            // Only match lists: dash/asterisk/plus followed by space and text
            // But NOT if it looks like ASCII art
            val unorderedMatch = if (!isAsciiArt) {
                Regex("^\\s*[-*+]\\s+(.+)$").find(line)
            } else null
            val orderedMatch = Regex("^\\s*\\d+\\.\\s+(.+)$").find(line)
            
            when {
                unorderedMatch != null -> {
                    if (inOrderedList) { result.append("</ol>"); inOrderedList = false }
                    if (!inUnorderedList) { result.append("<ul>"); inUnorderedList = true }
                    result.append("<li>${unorderedMatch.groupValues[1]}</li>")
                }
                orderedMatch != null -> {
                    if (inUnorderedList) { result.append("</ul>"); inUnorderedList = false }
                    if (!inOrderedList) { result.append("<ol>"); inOrderedList = true }
                    result.append("<li>${orderedMatch.groupValues[1]}</li>")
                }
                else -> {
                    if (inUnorderedList) { result.append("</ul>"); inUnorderedList = false }
                    if (inOrderedList) { result.append("</ol>"); inOrderedList = false }
                    result.appendLine(line)
                }
            }
        }
        
        if (inUnorderedList) result.append("</ul>")
        if (inOrderedList) result.append("</ol>")
        
        return result.toString()
    }
    
    private fun convertTablesToHtml(markdown: String): String {
        val lines = markdown.lines()
        val result = StringBuilder()
        var inTable = false
        var headerProcessed = false
        
        for (line in lines) {
            if (line.trim().startsWith("|") && line.trim().endsWith("|")) {
                val cells = line.trim().split("|").filter { it.isNotEmpty() }
                
                if (cells.all { it.trim().matches(Regex("-+")) }) continue
                
                if (!inTable) {
                    result.append("<table>")
                    inTable = true
                    headerProcessed = false
                }
                
                if (!headerProcessed) {
                    result.append("<tr>")
                    cells.forEach { result.append("<th>${it.trim()}</th>") }
                    result.append("</tr>")
                    headerProcessed = true
                } else {
                    result.append("<tr>")
                    cells.forEach { result.append("<td>${it.trim()}</td>") }
                    result.append("</tr>")
                }
            } else {
                if (inTable) {
                    result.append("</table>")
                    inTable = false
                }
                result.appendLine(line)
            }
        }
        
        if (inTable) result.append("</table>")
        
        return result.toString()
    }
    
    /**
     * Detect and wrap ASCII diagrams that are not inside code blocks.
     * ASCII diagrams often have patterns like:
     * - Box corners: +---+ or +--+
     * - Vertical lines: |
     * - Arrows: --> or <--
     * - Horizontal lines: ---
     * 
     * When we detect multiple consecutive lines with these patterns,
     * we wrap them in a code block to preserve formatting.
     */
    private fun wrapUnquotedAsciiDiagrams(markdown: String): String {
        // If already wrapped in code blocks, return as-is
        if (!markdown.contains("+") && !markdown.contains("|") && !markdown.contains("-->")) {
            return markdown
        }
        
        val lines = markdown.lines()
        val result = StringBuilder()
        val asciiBuffer = StringBuilder()
        var inCodeBlock = false
        var inAsciiDiagram = false
        
        fun isAsciiDiagramLine(line: String): Boolean {
            val trimmed = line.trim()
            // Pattern 1: Box drawing (+ at start/end with dashes)
            if (trimmed.matches(Regex("^\\+[-+]+\\+.*$"))) return true
            // Pattern 2: Vertical pipes with content
            if (trimmed.matches(Regex("^\\|.*\\|$"))) return true
            // Pattern 3: Arrow lines
            if (trimmed.contains("-->") || trimmed.contains("<--") || trimmed.contains("--mod-->") || trimmed.contains("--new-->")) return true
            // Pattern 4: Just dashes/arrows connecting boxes
            if (trimmed.matches(Regex("^[\\s|v^]*$")) && trimmed.contains("|")) return true
            if (trimmed.matches(Regex("^\\s*[|v^]+\\s*$"))) return true
            // Pattern 5: Lines that are mostly dashes (table-like separators within diagram)
            if (trimmed.matches(Regex("^[-+|\\s]+$")) && trimmed.length > 3 && trimmed.contains("+")) return true
            return false
        }
        
        for (line in lines) {
            // Track code block state
            if (line.trim().startsWith("```")) {
                if (inAsciiDiagram) {
                    // Close ASCII block before code block
                    result.append("```\n")
                    result.append(asciiBuffer)
                    result.append("```\n")
                    asciiBuffer.clear()
                    inAsciiDiagram = false
                }
                inCodeBlock = !inCodeBlock
                result.appendLine(line)
                continue
            }
            
            // Skip processing if inside a code block
            if (inCodeBlock) {
                result.appendLine(line)
                continue
            }
            
            if (isAsciiDiagramLine(line)) {
                if (!inAsciiDiagram) {
                    inAsciiDiagram = true
                }
                asciiBuffer.appendLine(line)
            } else {
                if (inAsciiDiagram) {
                    // End of ASCII diagram detected, flush buffer wrapped in code block
                    if (asciiBuffer.isNotEmpty()) {
                        result.append("```\n")
                        result.append(asciiBuffer)
                        result.append("```\n")
                    }
                    asciiBuffer.clear()
                    inAsciiDiagram = false
                }
                result.appendLine(line)
            }
        }
        
        // Handle trailing ASCII diagram
        if (inAsciiDiagram && asciiBuffer.isNotEmpty()) {
            result.append("```\n")
            result.append(asciiBuffer)
            result.append("```\n")
        }
        
        return result.toString()
    }

    /**
     * Sanitize Mermaid diagram content to prevent syntax errors.
     * Common issues:
     * - Special characters that break parsing (parentheses, quotes, brackets in labels)
     * - Invalid node/edge syntax
     * - Missing or incorrect diagram type declarations
     */
    private fun sanitizeMermaidContent(content: String): String {
        var sanitized = content.trim()
        
        // Remove any markdown code block markers that may have leaked in
        sanitized = sanitized.replace(Regex("^```\\w*\\s*"), "")
        sanitized = sanitized.replace(Regex("```\\s*$"), "")
        
        // Ensure diagram starts with a valid type declaration
        val validDiagramTypes = listOf(
            "graph", "flowchart", "sequenceDiagram", "classDiagram", 
            "stateDiagram", "erDiagram", "pie", "gantt", "journey", 
            "gitGraph", "mindmap", "timeline", "quadrantChart"
        )
        val startsWithValidType = validDiagramTypes.any { 
            sanitized.startsWith(it, ignoreCase = true) 
        }
        
        // If no valid diagram type, try to detect and add one
        if (!startsWithValidType) {
            // Check if it looks like a flowchart/graph
            if (sanitized.contains("-->") || sanitized.contains("---") || 
                sanitized.contains("==>") || sanitized.contains("-.-")) {
                sanitized = "graph TD\n$sanitized"
            } else if (sanitized.contains("->") && (sanitized.contains("participant") || 
                       sanitized.contains("Note") || sanitized.contains("activate"))) {
                sanitized = "sequenceDiagram\n$sanitized"
            } else {
                // Default to flowchart if unclear
                sanitized = "graph TD\n$sanitized"
            }
        }
        
        // Fix common syntax issues in node labels
        // Replace problematic characters in node labels with safe alternatives
        sanitized = sanitized.lines().map { line ->
            var fixedLine = line
            
            // Fix labels with parentheses - wrap in quotes if not already
            // Match patterns like A[Label (with parens)] and fix them
            fixedLine = fixedLine.replace(Regex("\\[([^\\]]*\\([^)]*\\)[^\\]]*)\\]")) { match ->
                val label = match.groupValues[1]
                    .replace("(", "&#40;")
                    .replace(")", "&#41;")
                "[$label]"
            }
            
            // Fix labels with curly braces inside square brackets
            fixedLine = fixedLine.replace(Regex("\\[([^\\]]*\\{[^}]*\\}[^\\]]*)\\]")) { match ->
                val label = match.groupValues[1]
                    .replace("{", "&#123;")
                    .replace("}", "&#125;")
                "[$label]"
            }
            
            // Fix labels with quotes - escape them
            fixedLine = fixedLine.replace(Regex("\\[([^\\]]*\"[^\\]]*)\\]")) { match ->
                val label = match.groupValues[1].replace("\"", "&quot;")
                "[$label]"
            }
            
            // Fix double colons that aren't part of valid syntax
            if (!fixedLine.contains(":::") && fixedLine.contains("::") && 
                !fixedLine.trim().startsWith("note") && !fixedLine.trim().startsWith("Note")) {
                fixedLine = fixedLine.replace("::", ": ")
            }
            
            fixedLine
        }.joinToString("\n")
        
        // Remove any empty lines at the start (after diagram type)
        val lines = sanitized.lines()
        if (lines.size > 1) {
            val firstLine = lines[0]
            val restLines = lines.drop(1).dropWhile { it.isBlank() }
            sanitized = (listOf(firstLine) + restLines).joinToString("\n")
        }
        
        return sanitized
    }
}

/**
 * Dialog for displaying review content in a new resizable window.
 * This dialog is non-modal, allowing users to work with the IDE while viewing.
 * Supports live updates as content streams in.
 */
class ReviewPopupDialog(
    project: Project?,
    private var htmlContent: String,
    title: String
) : DialogWrapper(project, true) {
    
    private var browser: JBCefBrowser? = null
    private var isInitialLoadComplete = false
    
    init {
        this.title = title
        isModal = false  // Non-modal so user can work with IDE while viewing
        init()
    }
    
    /**
     * Update the dialog content with new HTML (for live streaming updates)
     * Uses JavaScript to update content in-place, preserving scroll position
     */
    fun updateContent(newHtmlContent: String) {
        htmlContent = newHtmlContent
        SwingUtilities.invokeLater {
            try {
                if (!isInitialLoadComplete) {
                    browser?.loadHTML(htmlContent)
                    isInitialLoadComplete = true
                } else {
                    // Extract the content from the full HTML
                    // Look for content between the container divs
                    val progressMatch = Regex("<div id=\"progress-container\">(.*?)</div>", RegexOption.DOT_MATCHES_ALL)
                        .find(htmlContent)
                    val contentMatch = Regex("<div id=\"content-container\">(.*?)</div>\\s*</body>", RegexOption.DOT_MATCHES_ALL)
                        .find(htmlContent)
                    
                    val progressHtml = progressMatch?.groupValues?.get(1) ?: ""
                    val contentHtml = contentMatch?.groupValues?.get(1) ?: ""
                    
                    val escapedProgress = escapeForJavaScript(progressHtml)
                    val escapedContent = escapeForJavaScript(contentHtml)
                    
                    val script = """
                        (function() {
                            var scrollY = window.scrollY;
                            var isAtBottom = (window.innerHeight + window.scrollY) >= (document.body.scrollHeight - 50);
                            
                            var progressEl = document.getElementById('progress-container');
                            if (progressEl) progressEl.innerHTML = '$escapedProgress';
                            
                            var contentEl = document.getElementById('content-container');
                            if (contentEl) contentEl.innerHTML = '$escapedContent';
                            
                            // Re-render mermaid diagrams using Mermaid v10 API - silent error handling with validation
                            if (typeof mermaid !== 'undefined' && typeof isMermaidCode === 'function') {
                                try {
                                    var mermaidEls = document.querySelectorAll('.mermaid:not([data-processed])');
                                    mermaidEls.forEach(function(el, index) {
                                        var code = el.textContent.trim();
                                        if (code && isMermaidCode(code)) {
                                            mermaid.render('mermaid-popup-' + Date.now() + '-' + index, code).then(function(result) {
                                                el.innerHTML = result.svg;
                                                el.setAttribute('data-processed', 'true');
                                            }).catch(function(err) {
                                                el.innerHTML = '<pre style="color:#d4d4d4;background:#252525;padding:10px;border-radius:4px;white-space:pre-wrap;font-size:12px;">' + 
                                                    code.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>';
                                                el.setAttribute('data-processed', 'true');
                                            });
                                        } else {
                                            if (code) {
                                                el.innerHTML = '<pre style="color:#d4d4d4;background:#252525;padding:10px;border-radius:4px;white-space:pre-wrap;font-size:12px;">' + 
                                                    code.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</pre>';
                                            }
                                            el.setAttribute('data-processed', 'true');
                                        }
                                    });
                                } catch (e) {}
                            }
                            
                            if (isAtBottom) {
                                setTimeout(function() { window.scrollTo(0, document.body.scrollHeight); }, 50);
                            } else {
                                window.scrollTo(0, scrollY);
                            }
                        })();
                    """.trimIndent()
                    
                    browser?.cefBrowser?.executeJavaScript(script, "", 0)
                }
            } catch (e: Exception) {
                e.printStackTrace()
            }
        }
    }
    
    private fun escapeForJavaScript(str: String): String {
        return str
            .replace("\\", "\\\\")
            .replace("'", "\\'")
            .replace("\"", "\\\"")
            .replace("\n", "\\n")
            .replace("\r", "\\r")
            .replace("\t", "\\t")
    }
    
    override fun createCenterPanel(): JComponent {
        val panel = JPanel(BorderLayout())
        panel.preferredSize = Dimension(1000, 700)
        panel.minimumSize = Dimension(600, 400)
        panel.background = Color(30, 30, 30)
        
        try {
            if (JBCefApp.isSupported()) {
                browser = JBCefBrowser()
                browser?.loadHTML(htmlContent)
                panel.add(browser!!.component, BorderLayout.CENTER)
            } else {
                val label = JLabel("""
                    <html><body style='color:white;padding:20px;text-align:center;'>
                        <h3>JCEF not available</h3>
                        <p>Click 'Open in Browser' to view the content.</p>
                    </body></html>
                """.trimIndent())
                label.horizontalAlignment = SwingConstants.CENTER
                panel.add(label, BorderLayout.CENTER)
            }
        } catch (e: Exception) {
            val label = JLabel("<html><body style='color:white;padding:20px;'>Error: ${e.message}</body></html>")
            panel.add(label, BorderLayout.CENTER)
        }
        
        return panel
    }
    
    override fun createActions(): Array<Action> {
        return arrayOf(
            object : DialogWrapperAction("Open in Browser") {
                override fun doAction(e: java.awt.event.ActionEvent?) {
                    try {
                        val tempFile = File.createTempFile("micy_review_", ".html")
                        tempFile.deleteOnExit()
                        tempFile.writeText(htmlContent)
                        BrowserUtil.browse(tempFile.toURI())
                    } catch (ex: Exception) {
                        ex.printStackTrace()
                    }
                }
            },
            okAction
        )
    }
    
    override fun getPreferredFocusedComponent(): JComponent? = browser?.component as? JComponent
    
    override fun dispose() {
        browser?.dispose()
        super.dispose()
    }
}
