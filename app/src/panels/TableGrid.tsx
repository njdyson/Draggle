import type { Column, Row } from '../format2';
import { newId } from '../board';
import { Editable } from '../ui/Editable';
import type { BodyProps } from './bodies';

// A format 2 table: columns (with names) and rows of plain-text cells.
// Column and row changes are separate fields, so two people editing
// different cells rarely conflict.
export default function TableGridBody({ panel, edit, update }: BodyProps) {
  const columns: Column[] = Array.isArray(panel.columns) ? panel.columns : [];
  const rows: Row[] = Array.isArray(panel.rows) ? panel.rows : [];
  const hasHeader = columns.some((c) => c.name) || edit;

  const setCell = (rowId: string, colId: string, value: string) =>
    update({
      rows: rows.map((r) => {
        if (r.id !== rowId) return r;
        const cells = { ...r.cells };
        if (value.trim()) cells[colId] = value;
        else delete cells[colId];
        return { ...r, cells };
      }),
    });
  const addRow = () => update({ rows: [...rows, { id: newId('row'), cells: {} }] });
  const addColumn = () => update({ columns: [...columns, { id: newId('col'), name: '' }] });
  const removeRow = (id: string) => rows.length > 1 && update({ rows: rows.filter((r) => r.id !== id) });
  const removeColumn = (id: string) => {
    if (columns.length <= 1) return;
    const col = columns.find((c) => c.id === id);
    const used = rows.some((r) => r.cells[id]);
    if (used && !window.confirm(`Delete the column${col?.name ? ` "${col.name}"` : ''} and its cells?`)) return;
    update({ columns: columns.filter((c) => c.id !== id), rows: rows.map((r) => ({ ...r, cells: Object.fromEntries(Object.entries(r.cells).filter(([k]) => k !== id)) })) });
  };

  return (
    <div className="table-body">
      <div className="table-wrap">
        <table className="data-table grid">
          {hasHeader && (
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c.id}>
                    <Editable
                      as="span"
                      plain
                      singleLine
                      value={c.name}
                      disabled={!edit}
                      placeholder="Heading"
                      onCommit={(v) => update({ columns: columns.map((x) => (x.id === c.id ? { ...x, name: v } : x)) })}
                    />
                    {edit && columns.length > 1 && (
                      <button className="cell-remove" title="Delete column" onClick={() => removeColumn(c.id)}>
                        ×
                      </button>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                {columns.map((c, i) => (
                  <td key={c.id}>
                    <Editable plain value={r.cells[c.id] || ''} disabled={!edit} onCommit={(v) => setCell(r.id, c.id, v)} />
                    {edit && i === columns.length - 1 && rows.length > 1 && (
                      <button className="cell-remove row-remove" title="Delete row" onClick={() => removeRow(r.id)}>
                        ×
                      </button>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {edit && (
        <div className="table-tools">
          <button onClick={addRow}>+ Row</button>
          <button onClick={addColumn}>+ Column</button>
        </div>
      )}
    </div>
  );
}
