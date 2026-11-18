import { confirmFinancialEvidence } from '@/server/evidence';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return confirmFinancialEvidence(request, (await context.params).id);
}
