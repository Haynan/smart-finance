import { deleteFinancialEvidence } from '@/server/evidence';

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return deleteFinancialEvidence(request, (await context.params).id);
}
