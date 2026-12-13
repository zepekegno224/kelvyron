// Structured output contract for AI-executed work (analysis, planning, documents, deliverables, research).
export const EVIDENCE_LEVEL_ENUM = ['VERIFIED_FACT', 'SOURCE_SUPPORTED_FINDING', 'ESTIMATE', 'ASSUMPTION', 'HYPOTHESIS', 'RECOMMENDATION', 'UNKNOWN'];
export const WORK_SCHEMA = {
  type: 'object',
  required: ['summary', 'content', 'findings', 'criteria'],
  properties: {
    summary: { type: 'string', minLength: 1 },
    content: { type: 'string', minLength: 1 },
    findings: { type: 'array', items: { type: 'object', required: ['statement', 'level'], properties: {
      statement: { type: 'string' }, level: { enum: EVIDENCE_LEVEL_ENUM }, sourceId: { type: 'string' }, confidence: { type: 'string' }, limitations: { type: 'string' } } } },
    assumptions: { type: 'array', items: { type: 'string' } },
    recommendations: { type: 'array', items: { type: 'string' } },
    openQuestions: { type: 'array', items: { type: 'string' } },
    researchPlan: { type: 'array', items: { type: 'string' } },
    criteria: { type: 'array', items: { type: 'object', required: ['criterion', 'met', 'evidence'], properties: { criterion: { type: 'string' }, met: { type: 'boolean' }, evidence: { type: 'string' } } } },
  },
};

export const EVIDENCE_RULES = `Evidence rules (mandatory):
- Classify every finding with exactly one level: VERIFIED_FACT, SOURCE_SUPPORTED_FINDING, ESTIMATE, ASSUMPTION, HYPOTHESIS, RECOMMENDATION, UNKNOWN.
- VERIFIED_FACT and SOURCE_SUPPORTED_FINDING are allowed ONLY when you cite a sourceId from the SOURCES list provided. Never invent sources, URLs, statistics, market sizes, customer numbers, competitor prices, survey results, revenue figures or regulations.
- Numbers you derive or guess must be labeled ESTIMATE or ASSUMPTION and explain their basis in limitations.
- If information is missing, say UNKNOWN and add a research step to researchPlan.
- For each acceptance criterion, report met=true only if your output actually satisfies it, with concrete evidence (which section shows it).`;
