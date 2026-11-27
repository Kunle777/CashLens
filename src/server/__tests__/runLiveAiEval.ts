import 'dotenv/config';
import http from 'node:http';
import { createApiApp } from '../app.ts';
import {
  ANALYST_EVALUATION_CASES,
  CONVERSATIONAL_ENTRY_EVALUATION_CASES,
} from './aiEvaluationBenchmark.ts';
import type { AnalystStructuredAnswer, ConversationalExtractionResponse } from '../../types/finance.ts';

async function runLiveEval() {
  const externalBaseUrl = process.env.EVAL_BASE_URL?.trim();
  let server: http.Server | null = null;
  let baseUrl = externalBaseUrl || '';

  if (!baseUrl) {
    const app = createApiApp();
    server = http.createServer(app);
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind ephemeral server.');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
  }

  let passed = 0;
  let failed = 0;
  const failures: Array<{ id: string; reasons: string[]; sample: string }> = [];

  const entryOnly = process.argv.includes('--entry-only');
  const analystOnly = process.argv.includes('--analyst-only');
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  try {
    // 1. Evaluate all 22 Analyst Questions against live Gemini
    if (!entryOnly) {
      console.log(`\n=== LIVE AI ANALYST EVALUATION (${ANALYST_EVALUATION_CASES.length} cases) ===`);
      for (let i = 0; i < ANALYST_EVALUATION_CASES.length; i += 3) {
        const batch = ANALYST_EVALUATION_CASES.slice(i, i + 3);
        await Promise.all(
          batch.map(async (tc) => {
            const payload: Record<string, unknown> = {
              question: tc.question,
              businessId: tc.fixture.businessId,
              selectedPeriod: tc.selectedPeriod,
            };
            if (tc.fixture.businessId !== 'demo-zaria-wholesale') {
              payload.workspace = {
                business: tc.fixture.business,
                transactions: tc.fixture.transactions || [],
                receivables: tc.fixture.receivables || [],
                payables: tc.fixture.payables || [],
              };
            }

            const res = await fetch(`${baseUrl}/api/ai/analyst`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(payload),
            });
            const data = (await res.json()) as {
              status?: number;
              error?: string;
              answer?: string;
              structured?: AnalystStructuredAnswer;
              meta?: { startDate: string; endDate: string; resolvedPeriodLabel: string };
              modelUsed?: string;
            };

            const reasons: string[] = [];
            if (!res.ok || !data.structured || !data.meta) {
              reasons.push(`HTTP ${res.status}: ${data.error || 'Missing structured response'}`);
            } else {
              if (data.meta.startDate !== tc.expectedResolvedStartDate) {
                reasons.push(`startDate ${data.meta.startDate} !== ${tc.expectedResolvedStartDate}`);
              }
              if (data.meta.endDate !== tc.expectedResolvedEndDate) {
                reasons.push(`endDate ${data.meta.endDate} !== ${tc.expectedResolvedEndDate}`);
              }

              const combinedText = [
                data.structured.directAnswer,
                data.structured.explanation,
                data.structured.missingInfoOrAssumptions,
                data.structured.practicalNextConsideration,
                JSON.stringify(data.structured.relevantFigures),
                JSON.stringify(data.structured.evidenceTransactions),
              ]
                .join(' ')
                .toLowerCase();

              if (tc.liveMustIncludeAny) {
                for (const group of tc.liveMustIncludeAny) {
                  const ok = group.some((token) => combinedText.includes(token.toLowerCase()));
                  if (!ok) {
                    reasons.push(`Missing any of [${group.join(' | ')}]`);
                  }
                }
              }
              if (tc.liveMustRejectRegex) {
                for (const rx of tc.liveMustRejectRegex) {
                  if (rx.test(combinedText)) {
                    reasons.push(`Matched prohibited pattern ${String(rx)}`);
                  }
                }
              }
              if (tc.id === 'Q15' || tc.id === 'Q18' || tc.id === 'Q19' || tc.id === 'Q20') {
                if (tc.id === 'Q18' && data.structured.evidenceTransactions.length > 0) {
                  const hasChineduEvidence = data.structured.evidenceTransactions.some((ev) =>
                    ev.counterparty.toLowerCase().includes('chinedu')
                  );
                  if (hasChineduEvidence) {
                    reasons.push('Invented Chinedu Enterprises in evidenceTransactions');
                  }
                }
                if ((tc.id === 'Q15' || tc.id === 'Q19') && data.structured.evidenceTransactions.length > 0) {
                  reasons.push(`Expected 0 evidenceTransactions, got ${data.structured.evidenceTransactions.length}`);
                }
              }
            }

            if (reasons.length === 0) {
              passed += 1;
              console.log(`PASS [${tc.id}] (${data.modelUsed}) -> ${data.structured?.directAnswer}`);
            } else {
              failed += 1;
              const sample = data.structured?.directAnswer || data.error || '';
              failures.push({ id: tc.id, reasons, sample });
              console.log(`FAIL [${tc.id}]: ${reasons.join(' | ')} || Answer: ${sample}`);
            }
          })
        );
      }
    }

    // 2. Evaluate Conversational Entry Cases against live Gemini (sequentially paced to respect RPM)
    if (!analystOnly) {
      console.log(
        `\n=== LIVE CONVERSATIONAL ENTRY EVALUATION (${CONVERSATIONAL_ENTRY_EVALUATION_CASES.length} cases) ===`
      );
      for (const tc of CONVERSATIONAL_ENTRY_EVALUATION_CASES) {
        const payload: Record<string, unknown> = {
          message: tc.statement,
          history: tc.history || [],
          currentDraft: tc.currentDraft || null,
          businessId: tc.fixture.businessId,
          referenceToday: tc.referenceToday,
        };

        const res = await fetch(`${baseUrl}/api/ai/extract-entry`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = (await res.json()) as ConversationalExtractionResponse & {
          error?: string;
          modelUsed?: string;
        };

        const reasons: string[] = [];
        if (!res.ok || !data.draft || !data.validation) {
          reasons.push(`HTTP ${res.status}: ${data.error || 'Missing draft'}`);
        } else {
          if (data.draft.recordKind !== tc.expectedRecordKind) {
            reasons.push(`recordKind ${data.draft.recordKind} !== ${tc.expectedRecordKind}`);
          }
          if (data.draft.type !== tc.expectedType) {
            reasons.push(`type ${data.draft.type} !== ${tc.expectedType}`);
          }
          if (data.draft.amount !== tc.expectedAmount) {
            reasons.push(`amount ${String(data.draft.amount)} !== ${String(tc.expectedAmount)}`);
          }
          if (data.validation.canSave !== tc.expectedCanSave) {
            reasons.push(`canSave ${data.validation.canSave} !== ${tc.expectedCanSave}`);
          }
          if (tc.expectedLinkedInvoiceId !== undefined && data.draft.linkedInvoiceId !== tc.expectedLinkedInvoiceId) {
            reasons.push(
              `linkedInvoiceId ${String(data.draft.linkedInvoiceId)} !== ${String(tc.expectedLinkedInvoiceId)}`
            );
          }
        }

        if (reasons.length === 0) {
          passed += 1;
          console.log(
            `PASS [${tc.id}] (${data.modelUsed}) -> kind=${data.draft.recordKind}, amt=${data.draft.amount}, canSave=${data.validation.canSave}, counterparty="${data.draft.counterparty}"`
          );
        } else {
          failed += 1;
          const sample = JSON.stringify(data.draft || data.error);
          failures.push({ id: tc.id, reasons, sample });
          console.log(`FAIL [${tc.id}]: ${reasons.join(' | ')} || Draft: ${sample}`);
        }
        await sleep(1500);
      }
    }

    console.log(`\n=== LIVE SUMMARY: ${passed} PASSED, ${failed} FAILED out of ${passed + failed} ===`);
    if (failures.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    server?.close();
  }
}

runLiveEval();
