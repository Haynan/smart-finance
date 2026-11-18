import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/server/db/database.types';
import { TIME_ZONE } from '@/domain/dates/calendar';

export function readCalendarSync(client: SupabaseClient<Database>, household: string) {
  return client
    .from('bank_connections_read')
    .select('last_success_at')
    .eq('household_id', household)
    .not('last_success_at', 'is', null)
    .order('last_success_at', { ascending: false })
    .limit(1)
    .maybeSingle();
}

export function CalendarSync({ result }: { result: Awaited<ReturnType<typeof readCalendarSync>> }) {
  const lastSync = result.data?.last_success_at;
  return (
    <dl className="text-sm">
      <div>
        <dt className="font-semibold">Última sincronização do casal</dt>
        <dd>
          {result.error ? (
            'Consulta indisponível'
          ) : lastSync ? (
            <time dateTime={lastSync}>
              {new Intl.DateTimeFormat('pt-BR', {
                dateStyle: 'short',
                timeStyle: 'short',
                timeZone: TIME_ZONE,
              }).format(new Date(lastSync))}
            </time>
          ) : (
            'Sem sincronização registrada'
          )}
        </dd>
      </div>
    </dl>
  );
}
