import { downloadFinancialEvidence } from '@/server/evidence';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return downloadFinancialEvidence(request, (await context.params).id);
}
