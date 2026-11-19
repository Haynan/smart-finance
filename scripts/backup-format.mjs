import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

const schemaVersion = 1;
const maxLineBytes = 16 * 1024 * 1024;
const maxAttachmentBytes = 5 * 1024 * 1024;
const chunkBytes = 64 * 1024;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const sha = /^[0-9a-f]{64}$/;
const cents = /^(?:0|-?[1-9]\d{0,18})$/;
const totalColumns = new Map([
  ['private.bank_transactions', 'cents'],
  ['private.obligations', 'total_cents'],
  ['private.obligation_components', 'cents'],
  ['private.component_shares', 'cents'],
  ['private.payment_contributions', 'cents'],
  ['private.payment_allocations', 'cents'],
  ['private.settlement_postings', 'cents'],
]);
const rowKeys = new Map([
  ['public.onboarding_progress', ['member_id']],
  ['public.profiles', ['auth_user_id']],
  ['private.allowed_identities', ['member_order']],
  ['private.amount_versions', ['household_id', 'recurrence_id', 'effective_period', 'revision']],
  ['private.bank_difference_versions', ['household_id', 'obligation_id', 'version']],
  [
    'private.bank_reconciliation_reports',
    ['payment_id', 'payment_version', 'occurrence_id', 'report_version'],
  ],
  [
    'private.bank_reconciliation_reversal_parts',
    ['payment_id', 'reversal_version', 'obligation_id'],
  ],
  ['private.bank_reconciliation_reversals', ['payment_id', 'reversal_version']],
  ['private.bank_reconciliation_versions', ['payment_id', 'payment_version']],
  ['private.card_bill_refund_parts', ['adjustment_id', 'obligation_id']],
  ['private.card_payment_versions', ['payment_id', 'payment_version']],
  ['private.classification_identity_keys', ['household_id']],
  ['private.component_shares', ['component_id', 'member_id']],
  ['private.couple_reimbursement_versions', ['household_id', 'transfer_id', 'version']],
  [
    'private.debt_agreement_offsets',
    ['household_id', 'debt_id', 'agreement_version', 'obligation_id'],
  ],
  ['private.debt_agreement_versions', ['household_id', 'debt_id', 'version']],
  ['private.debt_terms', ['loan_id']],
  ['private.funding_links', ['household_id', 'obligation_id', 'funding_version']],
  ['private.operation_keys', ['household_id', 'actor_id', 'operation', 'key']],
  ['private.operational_plan_checks', ['household_id', 'platform']],
  ['private.payment_contributions', ['payment_id', 'payment_version', 'member_id']],
  ['private.payment_funding', ['payment_id', 'payment_version']],
  ['private.period_closure_history', ['household_id', 'period', 'version']],
  ['private.purchase_funding_reviews', ['household_id', 'obligation_id', 'version']],
  ['private.recurrence_charges', ['household_id', 'recurrence_id', 'period']],
  ['private.recurrence_payment_reports', ['household_id', 'occurrence_id']],
  ['private.third_party_card_terms', ['repayment_id']],
  ['private.transaction_identity_aliases', ['household_id', 'ref_id', 'kind', 'value']],
  ['private.transaction_obligation_links', ['transaction_id', 'obligation_id']],
]);
const extensions = new Map([
  ['application/pdf', /\.pdf$/iu],
  ['image/jpeg', /\.jpe?g$/iu],
  ['image/png', /\.png$/iu],
]);
const hash = () => createHash('sha256');
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isUuid = (value) => typeof value === 'string' && uuid.test(value);
const isSha = (value) => typeof value === 'string' && sha.test(value);

function exactKeys(value, keys) {
  return (
    isObject(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function parseLine(line) {
  if (
    typeof line !== 'string' ||
    line.length === 0 ||
    /[\r\n]/u.test(line) ||
    Buffer.byteLength(line) > maxLineBytes
  )
    throw new Error('Linha do backup inválida.');
  try {
    const data = JSON.parse(line);
    if (isObject(data)) return data;
  } catch {
    // Erros de JSON.parse podem incluir o conteúdo da linha.
  }
  throw new Error('Linha do backup inválida.');
}

function newBackup(tables, household, migration) {
  const list = Array.from(tables);
  const tableOrder = new Map(list.map((table, index) => [table, index]));
  if (
    list.length !== tableOrder.size ||
    list.some(
      (table) => typeof table !== 'string' || !/^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/u.test(table),
    )
  )
    throw new Error('Lista de tabelas do backup inválida.');
  if (household !== null && !isUuid(household)) throw new Error('Escopo do backup incompatível.');
  if (typeof migration !== 'string' || !/^\d{12,14}$/u.test(migration))
    throw new Error('Versão do backup incompatível.');
  return {
    household,
    migration,
    tableOrder,
    previousTable: -1,
    duplicateKeys: new Set(),
    rows: new Map(list.map((table) => [table, 0])),
    totals: new Map([...totalColumns].map(([table, column]) => [`${table}.${column}`, 0n])),
    members: new Map(),
    profiles: new Set(),
    attachments: 0,
    digest: hash(),
  };
}

function attachmentMetadata(row) {
  const {
    id,
    household_id: household,
    target_kind: targetKind,
    target_id: targetId,
    file_name: fileName,
    mime_type: mimeType,
    size_bytes: sizeBytes,
    state,
    sha256,
  } = row;
  const path = `${household}/${id}`;
  if (
    !isUuid(id) ||
    !isUuid(household) ||
    !isUuid(targetId) ||
    !['OBLIGATION', 'PAYMENT', 'JUSTIFICATION'].includes(targetKind) ||
    (Object.hasOwn(row, 'path') && row.path !== path) ||
    !['PENDING', 'ACTIVE', 'DELETE_PENDING', 'DELETED'].includes(state) ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    sizeBytes > maxAttachmentBytes ||
    typeof fileName !== 'string' ||
    [...fileName].length > 255 ||
    /[\p{Cc}\u2028\u2029/\\:]/u.test(fileName) ||
    !extensions.get(mimeType)?.test(fileName) ||
    !fileName.replace(/\.[^.]*$/u, '').trim() ||
    (sha256 !== null && !isSha(sha256)) ||
    (state === 'ACTIVE' && !isSha(sha256)) ||
    (state === 'PENDING' && sha256 !== null)
  )
    throw new Error('Metadados do anexo inválidos.');
  return state === 'ACTIVE' ? { id, path, fileName, mimeType, sizeBytes, sha256 } : null;
}

function registerRow(backup, record, line) {
  if (
    !exactKeys(record, ['type', 'table', 'row']) ||
    record.type !== 'row' ||
    !isObject(record.row)
  )
    throw new Error('Linha do backup inválida.');
  const { table, row } = record;
  const order = backup.tableOrder.get(table);
  if (order === undefined) throw new Error('Tabela não permitida no backup.');
  if (order < backup.previousTable) throw new Error('Ordem das tabelas do backup inválida.');
  if (order !== backup.previousTable) {
    backup.duplicateKeys.clear();
    backup.previousTable = order;
  }
  if (table !== 'public.profiles' || Object.hasOwn(row, 'household_id')) {
    const scoped = table === 'public.households' ? row.id : row.household_id;
    if (!isUuid(scoped) || (backup.household !== null && backup.household !== scoped))
      throw new Error('Escopo do backup incompatível.');
    backup.household = scoped;
  }

  const fields = rowKeys.get(table) ?? (Object.hasOwn(row, 'id') ? ['id'] : null);
  const values = fields?.map((name) => row[name]);
  if (
    values &&
    !values.every(
      (value) => (typeof value === 'string' && value.length > 0) || Number.isSafeInteger(value),
    )
  )
    throw new Error('Identidade do registro inválida.');
  const key = hash()
    .update(values ? JSON.stringify(values) : line)
    .digest('hex');
  if (backup.duplicateKeys.has(key)) throw new Error('Registro duplicado no backup.');
  backup.duplicateKeys.add(key);
  backup.rows.set(table, backup.rows.get(table) + 1);

  const column = totalColumns.get(table);
  if (column && !(table === 'private.bank_transactions' && row[column] === null)) {
    const value = row[column];
    if (typeof value !== 'string' || !cents.test(value))
      throw new Error('Centavos inválidos no backup.');
    const number = BigInt(value);
    if (number < -9223372036854775808n || number > 9223372036854775807n)
      throw new Error('Centavos inválidos no backup.');
    const field = `${table}.${column}`;
    backup.totals.set(field, backup.totals.get(field) + number);
  }
  if (table === 'public.household_members') {
    const { id, user_id: userId, member_order: slot } = row;
    if (!isUuid(id) || userId !== id || ![0, 1].includes(slot) || backup.members.has(slot))
      throw new Error('Identidades lógicas do backup inválidas.');
    backup.members.set(slot, id);
  }
  if (table === 'public.profiles') {
    if (!isUuid(row.auth_user_id)) throw new Error('Identidades lógicas do backup inválidas.');
    backup.profiles.add(row.auth_user_id);
  }
  if (table === 'private.allowed_identities' && Object.hasOwn(row, 'email'))
    throw new Error('Identidades lógicas do backup inválidas.');
  return table === 'private.financial_evidence' ? attachmentMetadata(row) : null;
}

function manifest(backup) {
  if (backup.rows.get('public.households') !== 1 || !isUuid(backup.household))
    throw new Error('Escopo do backup incompatível.');
  const members = [...backup.members]
    .sort(([first], [second]) => first - second)
    .map(([slot, id]) => ({ id, slot }));
  if (
    members.length === 0 ||
    (backup.tableOrder.has('public.profiles') &&
      (members.length !== backup.profiles.size ||
        !members.every(({ id }) => backup.profiles.has(id))))
  )
    throw new Error('Identidades lógicas do backup inválidas.');
  return {
    type: 'manifest',
    schema_version: schemaVersion,
    migration: backup.migration,
    household: backup.household,
    rows: Object.fromEntries(backup.rows),
    totals: Object.fromEntries([...backup.totals].map(([key, value]) => [key, value.toString()])),
    sha256: backup.digest.digest('hex'),
    members,
    attachments: backup.attachments,
  };
}

function addDigest(backup, line) {
  backup.digest.update(line + '\n', 'utf8');
}

function startRecord({ id, fileName, mimeType, sizeBytes, sha256 }) {
  return { type: 'attachment-start', id, fileName, mimeType, sizeBytes, sha256 };
}

function endRecord({ id, sizeBytes, sha256 }, chunks) {
  return { type: 'attachment-end', id, chunks, sizeBytes, sha256 };
}

async function* readAttachment(open, metadata) {
  try {
    yield* await open(metadata);
  } catch {
    throw new Error('Não foi possível ler o anexo do backup.');
  }
}

async function* attachmentRecords(open, metadata) {
  const digest = hash();
  const block = Buffer.alloc(chunkBytes);
  let used = 0;
  let copied = 0;
  let index = 0;
  yield startRecord(metadata);
  for await (const source of readAttachment(open, metadata)) {
    if (!(source instanceof Uint8Array)) throw new Error('Bloco do anexo inválido.');
    copied += source.length;
    if (copied > metadata.sizeBytes) throw new Error('Tamanho do anexo divergente.');
    digest.update(source);
    let offset = 0;
    while (offset < source.length) {
      const length = Math.min(chunkBytes - used, source.length - offset);
      block.set(source.subarray(offset, offset + length), used);
      used += length;
      offset += length;
      if (used === chunkBytes) {
        yield { type: 'attachment-chunk', id: metadata.id, index, data: block.toString('base64') };
        index += 1;
        used = 0;
      }
    }
  }
  if (copied !== metadata.sizeBytes) throw new Error('Tamanho do anexo divergente.');
  if (digest.digest('hex') !== metadata.sha256) throw new Error('Hash do anexo divergente.');
  if (used > 0) {
    yield {
      type: 'attachment-chunk',
      id: metadata.id,
      index,
      data: block.subarray(0, used).toString('base64'),
    };
    index += 1;
  }
  yield endRecord(metadata, index);
}

export async function* encodeBackup({ rows, openAttachment, household, migration, tables }) {
  const backup = newBackup(tables, household, migration);
  for await (const raw of rows) {
    const attachment = registerRow(backup, parseLine(raw), raw);
    addDigest(backup, raw);
    yield raw + '\n';
    if (attachment) {
      for await (const record of attachmentRecords(openAttachment, attachment)) {
        const line = JSON.stringify(record);
        addDigest(backup, line);
        yield line + '\n';
      }
      backup.attachments += 1;
    }
  }
  yield JSON.stringify(manifest(backup)) + '\n';
}

function matches(actual, expected) {
  const keys = Object.keys(expected);
  return exactKeys(actual, keys) && keys.every((key) => actual[key] === expected[key]);
}

async function consumeAttachment(pending, record, stage) {
  const { metadata, digest } = pending;
  if (!pending.started) {
    if (!matches(record, startRecord(metadata)))
      throw new Error('Início do anexo incompatível com os metadados.');
    pending.started = true;
    await stage?.(record);
    return false;
  }
  if (record.type === 'attachment-chunk') {
    if (
      !exactKeys(record, ['type', 'id', 'index', 'data']) ||
      record.id !== metadata.id ||
      record.index !== pending.chunks
    )
      throw new Error('Sequência do anexo inválida.');
    const size = Math.min(chunkBytes, metadata.sizeBytes - pending.bytes);
    if (
      size < 1 ||
      typeof record.data !== 'string' ||
      record.data.length !== Math.ceil(size / 3) * 4
    )
      throw new Error('Bloco do anexo inválido.');
    const bytes = Buffer.from(record.data, 'base64');
    if (bytes.length !== size || bytes.toString('base64') !== record.data)
      throw new Error('Bloco do anexo inválido.');
    pending.bytes += bytes.length;
    pending.chunks += 1;
    digest.update(bytes);
    await stage?.(record, bytes);
    return false;
  }
  if (!matches(record, endRecord(metadata, pending.chunks)))
    throw new Error('Sequência do anexo inválida.');
  if (pending.bytes !== metadata.sizeBytes) throw new Error('Tamanho do anexo divergente.');
  if (digest.digest('hex') !== metadata.sha256) throw new Error('Hash do anexo divergente.');
  await stage?.(record);
  return true;
}

function verifyManifest(actual, backup) {
  const expected = manifest(backup);
  if (actual.schema_version !== schemaVersion || actual.migration !== backup.migration)
    throw new Error('Versão do backup incompatível.');
  if (!exactKeys(actual, Object.keys(expected))) throw new Error('Manifesto do backup inválido.');
  if (actual.household !== expected.household) throw new Error('Escopo do backup incompatível.');
  if (actual.sha256 !== expected.sha256) throw new Error('Hash do backup divergente.');
  if (
    !matches(actual.rows, expected.rows) ||
    !matches(actual.totals, expected.totals) ||
    actual.attachments !== expected.attachments
  )
    throw new Error('Totais do backup divergentes.');
  if (
    !Array.isArray(actual.members) ||
    actual.members.length !== expected.members.length ||
    !expected.members.every((member, index) => matches(actual.members[index], member))
  )
    throw new Error('Identidades lógicas do backup inválidas.');
  return actual;
}

// O leitor entrega cada linha UTF-8 sem LF. O staging recebe linhas e blocos validados localmente.
export async function validateBackup(lines, { migration, tables, stageRow, stageAttachment }) {
  const backup = newBackup(tables, null, migration);
  let pending = null;
  let verified = null;
  for await (const raw of lines) {
    if (verified) throw new Error('Registros após o manifesto do backup.');
    const record = parseLine(raw);
    if (pending) {
      if (await consumeAttachment(pending, record, stageAttachment)) {
        pending = null;
        backup.attachments += 1;
      }
      addDigest(backup, raw);
    } else if (record.type === 'row') {
      const metadata = registerRow(backup, record, raw);
      await stageRow?.(raw);
      if (metadata) pending = { metadata, started: false, bytes: 0, chunks: 0, digest: hash() };
      addDigest(backup, raw);
    } else if (record.type === 'manifest') {
      verified = verifyManifest(record, backup);
    } else {
      throw new Error('Tipo ou sequência de registro inválida no backup.');
    }
  }
  if (pending) throw new Error('Anexo incompleto no backup.');
  if (!verified) throw new Error('Manifesto ausente no backup.');
  return verified;
}
