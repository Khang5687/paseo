import type { CSSProperties } from 'react';
import type { ASTNode, RendererProps, RendererMap } from '../types';
import { tableBodyRowStyle } from '../styles';
import { extractNodeText } from '../utils';

function longestLinkWord(node: ASTNode): number {
  const words =
    node.type === 'Link'
      ? extractNodeText(node)
          .split(/\s+/)
          .map((word) => word.length)
      : node.children?.map(longestLinkWord);
  return Math.max(0, ...(words ?? []));
}

/**
 * A narrow table squeezes a column to its longest word, and a link, which may break between any two
 * characters, to a few letters. Every cell asks for room for its text on one line, up to 120px; the
 * table scrolls sideways from there. A link's longest word stays whole at the widest letters, about
 * 1.6ch each.
 */
function cellStyle(node: ASTNode, style: CSSProperties): CSSProperties {
  const letters = Math.max(extractNodeText(node).length, longestLinkWord(node) * 1.6);
  return { ...style, minWidth: `min(120px, ${letters}ch)` };
}

function TableRenderer({ node, styles, renderChildren }: RendererProps) {
  return (
    <div style={styles.tableWrapper}>
      <table style={styles.table}>{renderChildren(node)}</table>
    </div>
  );
}

function TableHeadRenderer({ node, renderChildren }: RendererProps) {
  return <thead>{renderChildren(node)}</thead>;
}

// Renders <tr> directly instead of delegating to TableRowRenderer because
// zebra-striping requires the row index, which renderChildren doesn't provide.
function TableBodyRenderer({ node, style, renderChildren }: RendererProps) {
  return (
    <tbody>
      {node.children?.map((rowNode, rowIndex) => (
        <tr key={`row-${rowIndex}`} style={tableBodyRowStyle(style, rowIndex)}>
          {renderChildren(rowNode)}
        </tr>
      ))}
    </tbody>
  );
}

function TableRowRenderer({ node, renderChildren }: RendererProps) {
  return <tr>{renderChildren(node)}</tr>;
}

function TableHeaderCellRenderer({
  node,
  styles,
  renderChildren,
}: RendererProps) {
  return (
    <th
      style={cellStyle(
        node,
        styles.tableHeaderCell[node.attributes?.align ?? 'default']
      )}
    >
      {renderChildren(node)}
    </th>
  );
}

function TableCellRenderer({ node, styles, renderChildren }: RendererProps) {
  return (
    <td
      style={cellStyle(
        node,
        styles.tableCell[node.attributes?.align ?? 'default']
      )}
    >
      {renderChildren(node)}
    </td>
  );
}

export const tableRenderers: RendererMap = {
  Table: TableRenderer,
  TableHead: TableHeadRenderer,
  TableBody: TableBodyRenderer,
  TableRow: TableRowRenderer,
  TableHeaderCell: TableHeaderCellRenderer,
  TableCell: TableCellRenderer,
};
