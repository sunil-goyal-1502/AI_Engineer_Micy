import { structuredPatch } from 'diff';

export interface ReviewableRange {
    start: number; // 1-based, inclusive
    end: number;   // 1-based, inclusive
}

export interface PrFileReviewContext {
    /** 1-based line numbers on the PR (right side / target) */
    changedLines: Set<number>;
    /** Exact changed-only ranges (1-based, inclusive) */
    changedRanges: ReviewableRange[];
    /** The exact ranges that were included in the snippet (subset of changedLines +/- context) */
    reviewableRanges: ReviewableRange[];
    /** Numbered snippet (uses original file line numbers) */
    snippet: string;
}

function clamp(n: number, min: number, max: number): number {
    return Math.max(min, Math.min(max, n));
}

function mergeRanges(ranges: ReviewableRange[]): ReviewableRange[] {
    const sorted = [...ranges]
        .filter(r => Number.isFinite(r.start) && Number.isFinite(r.end) && r.start >= 1 && r.end >= r.start)
        .sort((a, b) => a.start - b.start);

    const merged: ReviewableRange[] = [];
    for (const r of sorted) {
        const last = merged[merged.length - 1];
        if (!last || r.start > last.end + 1) {
            merged.push({ start: r.start, end: r.end });
        } else {
            last.end = Math.max(last.end, r.end);
        }
    }
    return merged;
}

/**
 * Computes the set of modified (new/added) line numbers for the target file,
 * and builds a compact review snippet containing only changed hunks with a bit of context.
 */
export function buildPrFileReviewContext(options: {
    baseText: string | undefined;
    targetText: string | undefined;
    contextLines?: number;
    maxSnippetChars?: number;
    maxRanges?: number;
}): PrFileReviewContext {
    const baseText = options.baseText ?? '';
    const targetText = options.targetText ?? '';
    const contextLines = typeof options.contextLines === 'number' ? Math.max(0, Math.floor(options.contextLines)) : 5;
    const maxSnippetChars = typeof options.maxSnippetChars === 'number' ? Math.max(1000, Math.floor(options.maxSnippetChars)) : 18_000;
    const maxRanges = typeof options.maxRanges === 'number' ? Math.max(1, Math.floor(options.maxRanges)) : 20;

    const targetLines = targetText.split('\n');
    const changedLines = new Set<number>();

    // Fast-path: brand new file (no base) → all target lines are "changed".
    // We'll still cap snippet size later.
    const isNewFile = baseText.trim().length === 0 && targetText.trim().length > 0;

    if (isNewFile) {
        for (let i = 1; i <= targetLines.length; i++) changedLines.add(i);
    } else {
        const patch = structuredPatch('base', 'target', baseText, targetText, '', '', { context: 0 });
        for (const hunk of patch.hunks ?? []) {
            let newLine = hunk.newStart;
            // Note: oldLine not required for our changed-lines tracking
            for (const line of hunk.lines ?? []) {
                if (line.startsWith('+')) {
                    changedLines.add(newLine);
                    newLine++;
                } else if (line.startsWith(' ')) {
                    newLine++;
                } else if (line.startsWith('-')) {
                    // deletion: does not advance new line
                } else {
                    // fallback: treat as context
                    newLine++;
                }
            }
        }
    }

    // If the diff is only deletions, there are no "right side" lines to comment on.
    if (changedLines.size === 0) {
        return { changedLines, changedRanges: [], reviewableRanges: [], snippet: '' };
    }

    // Build ranges centered around changed lines.
    const sortedChanged = [...changedLines].sort((a, b) => a - b);
    const preliminary: ReviewableRange[] = [];

    // Group changed lines into contiguous groups so we don't create 1000 tiny ranges.
    let groupStart = sortedChanged[0];
    let prev = sortedChanged[0];
    for (let i = 1; i < sortedChanged.length; i++) {
        const cur = sortedChanged[i];
        if (cur === prev + 1) {
            prev = cur;
            continue;
        }
        preliminary.push({ start: groupStart, end: prev });
        groupStart = cur;
        prev = cur;
    }
    preliminary.push({ start: groupStart, end: prev });

    const changedRanges = mergeRanges(preliminary);

    const withContext = preliminary.map(r => ({
        start: clamp(r.start - contextLines, 1, Math.max(1, targetLines.length)),
        end: clamp(r.end + contextLines, 1, Math.max(1, targetLines.length))
    }));

    let ranges = mergeRanges(withContext);

    // Hard cap the number of ranges to keep prompts bounded.
    if (ranges.length > maxRanges) {
        ranges = ranges.slice(0, maxRanges);
    }

    // Build snippet and respect maxSnippetChars.
    const parts: string[] = [];
    let totalChars = 0;

    for (let i = 0; i < ranges.length; i++) {
        const r = ranges[i];
        if (i > 0) {
            const sep = '\n...\n';
            parts.push(sep);
            totalChars += sep.length;
        }

        for (let lineNo = r.start; lineNo <= r.end; lineNo++) {
            const lineText = targetLines[lineNo - 1] ?? '';
            const rendered = `${lineNo}: ${lineText}`;
            if (totalChars + rendered.length + 1 > maxSnippetChars) {
                parts.push('\n... (snippet truncated)');
                return { changedLines, changedRanges, reviewableRanges: ranges, snippet: parts.join('\n') };
            }
            parts.push(rendered);
            totalChars += rendered.length + 1;
        }
    }

    return { changedLines, changedRanges, reviewableRanges: ranges, snippet: parts.join('\n') };
}

export function isLineInRanges(line: number, ranges: ReviewableRange[]): boolean {
    if (!Number.isFinite(line) || line < 1) return false;
    for (const r of ranges) {
        if (line >= r.start && line <= r.end) return true;
    }
    return false;
}
