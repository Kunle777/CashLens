import type { AnalystModelConfig } from './geminiClient.ts';
import type { AnalystConversationIntent } from './deterministicAnalyst.ts';

export type AnalystModelTier = 'routine' | 'intermediate' | 'advanced';

export interface AnalystModelRoute {
  tier: AnalystModelTier;
  selectedModel: string;
  fallbackModel: string;
  reason: 'multi_period' | 'multi_factor' | 'reasoning_intent' | 'routine_lookup';
}

function evidenceGroups(metricIds: string[]): Set<string> {
  const groups = new Set<string>();
  for (const id of metricIds) {
    if (id.startsWith('cash_') || id.endsWith('_cash.current')) groups.add('cash');
    if (id.startsWith('invoice_sales') || id.startsWith('cash_collections')) groups.add('sales_collections');
    if (id.startsWith('expenses_paid') || id.startsWith('expense_category')) groups.add('expenses');
    if (id.startsWith('receivables')) groups.add('receivables');
    if (id.startsWith('payables')) groups.add('payables');
  }
  return groups;
}

/** Routes locally from the question, resolved intent/history and currently available evidence. */
export function routeAnalystModel(input: {
  question: string;
  resolvedQuestion?: string;
  intent: AnalystConversationIntent;
  history?: Array<{ role: 'user' | 'model'; text: string }>;
  availableMetricIds?: string[];
  models: AnalystModelConfig;
}): AnalystModelRoute {
  const question = `${input.question} ${input.resolvedQuestion || ''} ${(input.history || [])
    .filter((turn) => turn.role === 'user').slice(-3).map((turn) => turn.text).join(' ')}`.toLowerCase();
  const groups = evidenceGroups(input.availableMetricIds || []);
  const multiPeriod = /\b(?:multiple periods?|several periods?|across periods?|over time|trend|period[- ]over[- ]period|compare .* (?:months?|periods?)|last (?:two|3|three) periods?)\b/i.test(question);
  const namedFactors = [
    /cash|cash flow|cash position|collections?|money received/i,
    /receivables?|customers? owe/i,
    /payables?|supplier bills?|obligations/i,
    /expenses?|spending|stock purchases?/i,
    /sales|invoices?/i,
  ].filter((pattern) => pattern.test(question)).length;
  const multiFactor = namedFactors >= 3 && /\b(?:investigate|analyse|analyze|explain|why|relationship|interact|while|although|and)\b/i.test(question);
  if ((multiPeriod || multiFactor) && groups.size >= 2) {
    return {
      tier: 'advanced', selectedModel: input.models.advancedModel, fallbackModel: input.models.intermediateModel,
      reason: multiPeriod ? 'multi_period' : 'multi_factor',
    };
  }

  const inheritedIntent = input.intent === 'general' || input.intent === 'clarification'
    ? input.history?.filter((turn) => turn.role === 'user').slice(-1)[0]?.text || ''
    : '';
  const needsReasoning = ['cash_flow', 'recommendations', 'explanation', 'comparison'].includes(input.intent) ||
    /why is my cash|compare (?:my )?(?:income|sales|expenses)|relationship between|how can i improve collections/i.test(question) ||
    /cash flow|reducing even though|improve collections/i.test(inheritedIntent);
  if (needsReasoning) {
    return {
      tier: 'intermediate', selectedModel: input.models.intermediateModel, fallbackModel: input.models.advancedModel,
      reason: 'reasoning_intent',
    };
  }
  return {
    tier: 'routine', selectedModel: input.models.routineModel, fallbackModel: input.models.intermediateModel,
    reason: 'routine_lookup',
  };
}
