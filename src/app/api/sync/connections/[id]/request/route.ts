import { authenticatedSync } from '@/server/pluggy/sync';

export const maxDuration = 300;
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return authenticatedSync(request, (await context.params).id, 'REQUEST');
}
