import * as vscode from 'vscode';
import type { DGrepQueryInput } from './dgrepService';

export interface DGrepPlannedQuery extends DGrepQueryInput {
    namespaceRegex?: string;
    nameRegex?: string;
    reasoning?: string;
}

function extractJsonObject(text: string): string {
    const first = text.indexOf('{');
    const last = text.lastIndexOf('}');
    if (first === -1 || last === -1 || last <= first) {
        throw new Error('Model did not return JSON');
    }
    return text.slice(first, last + 1);
}

function isValidIsoUtc(value: string): boolean {
    // Accept ISO strings that parse and include a timezone (Z or +/-)
    const t = Date.parse(value);
    if (Number.isNaN(t)) return false;
    return /z$|[+-]\d{2}:?\d{2}$/i.test(value);
}

export async function planDGrepQueryFromNaturalLanguage(
    naturalLanguage: string,
    defaults: {
        nowUtc: string;
        defaultNamespaceRegex: string;
        defaultMaxRows: number;
        defaultWindowMinutes: number;
    },
    token: vscode.CancellationToken
): Promise<DGrepPlannedQuery> {
    const [model] = await vscode.lm.selectChatModels({ vendor: 'copilot', family: 'gpt-4o' });
    if (!model) {
        throw new Error('No language model available. Ensure GitHub Copilot is active.');
    }

    const prompt = `You translate a natural-language log request into a DGrep query plan.

Return ONLY a single JSON object (no markdown, no code fences).

Inputs:
- nowUtc: ${defaults.nowUtc}
- defaultNamespaceRegex: ${JSON.stringify(defaults.defaultNamespaceRegex)}

User request:
${naturalLanguage}

Output JSON schema:
{
  "startTimeUtc": "ISO 8601 UTC timestamp with timezone (Z preferred)",
  "endTimeUtc": "ISO 8601 UTC timestamp with timezone (Z preferred)",
  "query": "DGrep server query text (best-effort)",
  "maxRows": number,
  "queryType": "optional DGrep QueryType enum name",
  "namespaceRegex": "optional regex; MUST be same or narrower than defaultNamespaceRegex",
  "nameRegex": "optional regex to scope event names",
  "reasoning": "short explanation for chosen time range/filters"
}

Rules:
- If user does not specify a time range, use last ${defaults.defaultWindowMinutes} minutes ending at nowUtc.
- Interpret relative ranges ("last 2h", "since yesterday") and convert to absolute UTC.
- Prefer adding filters via nameRegex/namespaceRegex over overly complex query text.
- Keep maxRows <= ${defaults.defaultMaxRows}.
- Do not invent secrets/tokens/endpoints.
`;

    const response = await model.sendRequest([
        vscode.LanguageModelChatMessage.User(prompt)
    ], {}, token);

    let text = '';
    for await (const part of response.stream) {
        if (part instanceof vscode.LanguageModelTextPart) {
            text += part.value;
        }
    }

    const jsonText = extractJsonObject(text.trim());
    const parsed = JSON.parse(jsonText) as Partial<DGrepPlannedQuery>;

    const maxRows = typeof parsed.maxRows === 'number' && parsed.maxRows > 0
        ? Math.min(parsed.maxRows, defaults.defaultMaxRows)
        : defaults.defaultMaxRows;

    const now = new Date(defaults.nowUtc);
    const endTimeUtc = typeof parsed.endTimeUtc === 'string' && isValidIsoUtc(parsed.endTimeUtc)
        ? parsed.endTimeUtc
        : now.toISOString();

    const startFallback = new Date(now.getTime() - defaults.defaultWindowMinutes * 60_000).toISOString();
    const startTimeUtc = typeof parsed.startTimeUtc === 'string' && isValidIsoUtc(parsed.startTimeUtc)
        ? parsed.startTimeUtc
        : startFallback;

    const startMs = Date.parse(startTimeUtc);
    const endMs = Date.parse(endTimeUtc);
    if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) {
        throw new Error('Invalid time range produced by model');
    }

    if (typeof parsed.query !== 'string' || !parsed.query.trim()) {
        throw new Error('Model did not produce a query');
    }

    const plan: DGrepPlannedQuery = {
        startTimeUtc,
        endTimeUtc,
        query: parsed.query,
        queryType: typeof parsed.queryType === 'string' ? parsed.queryType : undefined,
        maxRows,
        namespaceRegex: typeof parsed.namespaceRegex === 'string' ? parsed.namespaceRegex : undefined,
        nameRegex: typeof parsed.nameRegex === 'string' ? parsed.nameRegex : undefined,
        reasoning: typeof parsed.reasoning === 'string' ? parsed.reasoning : undefined
    };

    return plan;
}
