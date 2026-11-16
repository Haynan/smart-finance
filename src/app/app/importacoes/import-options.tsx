'use client';
import type { StatementOptions } from '@/domain/statement-import';

export function ImportOptions({
  format,
  options,
  onFormat,
}: {
  format: 'CSV' | 'OFX';
  options: StatementOptions | null;
  onFormat: (format: 'CSV' | 'OFX') => void;
}) {
  return (
    <>
      <div className="field">
        <label htmlFor="statement-format">Formato do arquivo</label>
        <select
          id="statement-format"
          value={format}
          onChange={(event) => onFormat(event.target.value === 'OFX' ? 'OFX' : 'CSV')}
        >
          <option value="CSV">CSV</option>
          <option value="OFX">OFX</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor="statement-encoding">Codificação</label>
        <select id="statement-encoding" name="encoding" defaultValue={options?.encoding ?? 'utf-8'}>
          <option value="utf-8">UTF-8</option>
          <option value="windows-1252">Windows-1252</option>
        </select>
      </div>
      {format === 'CSV' && (
        <>
          <div className="field">
            <label htmlFor="statement-delimiter">Separador de colunas</label>
            <select
              id="statement-delimiter"
              name="delimiter"
              defaultValue={options?.format === 'CSV' ? options.delimiter : ';'}
            >
              <option value=";">Ponto e vírgula (;)</option>
              <option value=",">Vírgula (,)</option>
            </select>
          </div>
          <label>
            <input
              type="checkbox"
              name="hasHeader"
              defaultChecked={options?.format === 'CSV' ? options.hasHeader : true}
            />{' '}
            Primeira linha contém cabeçalho
          </label>
          <div className="field">
            <label htmlFor="statement-date-format">Formato das datas</label>
            <select
              id="statement-date-format"
              name="dateFormat"
              defaultValue={options?.format === 'CSV' ? options.dateFormat : 'BR'}
            >
              <option value="BR">dd/MM/aaaa</option>
              <option value="ISO">aaaa-MM-dd</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="statement-number-format">Formato dos valores</label>
            <select
              id="statement-number-format"
              name="numberFormat"
              defaultValue={options?.format === 'CSV' ? options.numberFormat : 'PT_BR'}
            >
              <option value="PT_BR">1.234,56</option>
              <option value="EN_US">1,234.56</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="statement-currency">Moeda do extrato</label>
            <input
              id="statement-currency"
              name="currency"
              maxLength={3}
              defaultValue={options?.format === 'CSV' ? options.currency : 'BRL'}
            />
          </div>
          <p>Informe o número de cada coluna, começando em 1. Confira os resultados na prévia.</p>
          {(['date', 'description', 'amount'] as const).map((column, index) => (
            <div className="field" key={column}>
              <label htmlFor={`statement-${column}`}>
                Coluna{' '}
                {column === 'date'
                  ? 'da data'
                  : column === 'description'
                    ? 'da descrição'
                    : 'do valor'}
              </label>
              <input
                id={`statement-${column}`}
                name={`${column}Column`}
                type="number"
                min={1}
                step={1}
                defaultValue={options?.format === 'CSV' ? options.columns[column] + 1 : index + 1}
              />
            </div>
          ))}
          <div className="field">
            <label htmlFor="statement-direction">Identificação de entradas e saídas</label>
            <select
              id="statement-direction"
              name="directionMode"
              defaultValue={options?.format === 'CSV' ? options.direction.mode : 'SIGNED'}
            >
              <option value="SIGNED">Pelo sinal: positivo é entrada, negativo é saída</option>
              <option value="COLUMN">Por uma coluna específica</option>
            </select>
          </div>
          <details className="disclosure">
            <summary>Configuração da coluna de direção</summary>
            <p>Preencha somente quando escolher uma coluna específica.</p>
            <div className="field">
              <label htmlFor="statement-direction-column">Coluna da direção</label>
              <input
                id="statement-direction-column"
                name="directionColumn"
                type="number"
                min={1}
                step={1}
                defaultValue={
                  options?.format === 'CSV' && options.direction.mode === 'COLUMN'
                    ? options.direction.column + 1
                    : 4
                }
              />
            </div>
            <div className="field">
              <label htmlFor="statement-in">Texto que identifica entrada</label>
              <input
                id="statement-in"
                name="inValue"
                defaultValue={
                  options?.format === 'CSV' && options.direction.mode === 'COLUMN'
                    ? options.direction.inValue
                    : 'C'
                }
              />
            </div>
            <div className="field">
              <label htmlFor="statement-out">Texto que identifica saída</label>
              <input
                id="statement-out"
                name="outValue"
                defaultValue={
                  options?.format === 'CSV' && options.direction.mode === 'COLUMN'
                    ? options.direction.outValue
                    : 'D'
                }
              />
            </div>
          </details>
        </>
      )}
    </>
  );
}
