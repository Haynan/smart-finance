import { prepareFinancialEvidence } from '@/server/evidence';

export function POST(request: Request) {
  return prepareFinancialEvidence(request);
}
