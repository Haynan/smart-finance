import { downloadFinancialEvidence, issueFinancialEvidenceDownload } from '@/server/evidence';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return issueFinancialEvidenceDownload(request, (await context.params).id);
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return downloadFinancialEvidence(request, (await context.params).id);
}
