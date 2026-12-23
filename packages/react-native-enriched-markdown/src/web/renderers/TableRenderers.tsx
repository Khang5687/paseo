import { useEffect, useRef, type CSSProperties, type RefObject } from 'react';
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

const EDGE_FADE = '28px';

function edgeFadeMask(table: HTMLElement): string {
  const { clientWidth, scrollLeft, scrollWidth } = table;
  const hidden = scrollWidth - clientWidth;
  // Right to left, the offset runs from 0 at the right edge down to minus the hidden width.
  const start = getComputedStyle(table).direction === 'rtl' ? hidden + scrollLeft : scrollLeft;
  const fadesLeft = start > 1;
  const fadesRight = hidden - start > 1;
  if (!fadesLeft && !fadesRight) return 'none';
  const left = fadesLeft ? `transparent, #000 ${EDGE_FADE}` : '#000';
  const right = fadesRight ? `#000 calc(100% - ${EDGE_FADE}), transparent` : '#000';
  return `linear-gradient(to right, ${left}, ${right})`;
}

/**
 * Fades the edge that has more columns past it, since a table can be cut right between two columns.
 * Written to the element only when an edge starts or stops hiding something: scrolling renders and
 * paints nothing new. The mask fades the pixels, so it fits every row color and takes no taps.
 */
function useEdgeFade(ref: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const table = ref.current;
    if (!table) return;
    let shown = 'none';
    const update = () => {
      const mask = edgeFadeMask(table);
      if (mask === shown) return;
      shown = mask;
      table.style.maskImage = mask;
    };
    // Reports once at the start, after layout.
    const sizes = new ResizeObserver(update);
    sizes.observe(table);
    if (table.firstElementChild) sizes.observe(table.firstElementChild);
    table.addEventListener('scroll', update, { passive: true });
    return () => {
      sizes.disconnect();
      table.removeEventListener('scroll', update);
    };
  }, [ref]);
}

function TableRenderer({ node, styles, renderChildren }: RendererProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEdgeFade(ref);
  return (
    <div ref={ref} style={styles.tableWrapper}>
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
