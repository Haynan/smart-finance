export function localDockerHost(value) {
  const pipe = /^npipe:\/\/\/\/\.\/pipe\/[a-z0-9._-]+$/i;
  const socket = /^unix:\/\/\/(?:[a-z0-9._-]+\/)*[a-z0-9._-]+\.sock$/i;
  if (typeof value !== 'string' || (!pipe.test(value) && !socket.test(value)))
    throw new Error('Backup requer um transporte Docker local por socket ou named pipe.');
  return value;
}

export function restoreProjectId(config, linked) {
  const [project, ...sections] = config.split(/^[ \t]*(?=\[)/m);
  const id =
    /^project_id[ \t]*=[ \t]*"(smart-finance-restore-[a-z0-9][a-z0-9-]{0,27})"[ \t]*\r?$/m.exec(
      project,
    )?.[1];
  const seeds = sections.filter((section) => /^\[db\.seed\][ \t]*\r?$/m.test(section));
  const seedDisabled =
    seeds.length === 1 &&
    [...seeds[0].matchAll(/^enabled[ \t]*=[ \t]*(true|false)[ \t]*\r?$/gm)]
      .map((match) => match[1])
      .join() === 'false';
  if (linked || !id || !seedDisabled)
    throw new Error(
      'Restauração exige projeto isolado, sem vínculo remoto e com seed desabilitado.',
    );
  return id;
}

export function localBackupStatus(status, purpose) {
  const api = URL.parse(status?.API_URL);
  const database = URL.parse(status?.DB_URL);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'];
  const port = purpose === 'restore' ? 55321 : purpose === 'source' ? 54321 : 0;
  if (
    !port ||
    !api ||
    api.protocol !== 'http:' ||
    !loopback.includes(api.hostname) ||
    Number(api.port) !== port ||
    api.pathname !== '/' ||
    api.username ||
    api.password ||
    api.search ||
    api.hash ||
    !database ||
    !['postgres:', 'postgresql:'].includes(database.protocol) ||
    !loopback.includes(database.hostname) ||
    Number(database.port) !== port + 1 ||
    database.username !== 'postgres' ||
    database.pathname !== '/postgres' ||
    database.search ||
    database.hash ||
    typeof status.SECRET_KEY !== 'string' ||
    !status.SECRET_KEY
  )
    throw new Error('A configuração não corresponde ao Supabase local esperado.');
  return { url: api.origin, key: status.SECRET_KEY };
}
