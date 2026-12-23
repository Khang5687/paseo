"use strict";

import { tableBodyRowStyle } from "../styles.js";
import { extractNodeText } from "../utils.js";
import { jsx as _jsx } from "react/jsx-runtime";
function longestLinkWord(node) {
  const words = node.type === 'Link' ? extractNodeText(node).split(/\s+/).map(word => word.length) : node.children?.map(longestLinkWord);
  return Math.max(0, ...(words ?? []));
}

/**
 * A narrow table squeezes a column to its longest word, and a link, which may break between any two
 * characters, to a few letters. Every cell asks for room for its text on one line, up to 120px; the
 * table scrolls sideways from there. A link's longest word stays whole at the widest letters, about
 * 1.6ch each.
 */
function cellStyle(node, style) {
  const letters = Math.max(extractNodeText(node).length, longestLinkWord(node) * 1.6);
  return {
    ...style,
    minWidth: `min(120px, ${letters}ch)`
  };
}
function TableRenderer({
  node,
  styles,
  renderChildren
}) {
  return /*#__PURE__*/_jsx("div", {
    style: styles.tableWrapper,
    children: /*#__PURE__*/_jsx("table", {
      style: styles.table,
      children: renderChildren(node)
    })
  });
}
function TableHeadRenderer({
  node,
  renderChildren
}) {
  return /*#__PURE__*/_jsx("thead", {
    children: renderChildren(node)
  });
}

// Renders <tr> directly instead of delegating to TableRowRenderer because
// zebra-striping requires the row index, which renderChildren doesn't provide.
function TableBodyRenderer({
  node,
  style,
  renderChildren
}) {
  return /*#__PURE__*/_jsx("tbody", {
    children: node.children?.map((rowNode, rowIndex) => /*#__PURE__*/_jsx("tr", {
      style: tableBodyRowStyle(style, rowIndex),
      children: renderChildren(rowNode)
    }, `row-${rowIndex}`))
  });
}
function TableRowRenderer({
  node,
  renderChildren
}) {
  return /*#__PURE__*/_jsx("tr", {
    children: renderChildren(node)
  });
}
function TableHeaderCellRenderer({
  node,
  styles,
  renderChildren
}) {
  return /*#__PURE__*/_jsx("th", {
    style: cellStyle(node, styles.tableHeaderCell[node.attributes?.align ?? 'default']),
    children: renderChildren(node)
  });
}
function TableCellRenderer({
  node,
  styles,
  renderChildren
}) {
  return /*#__PURE__*/_jsx("td", {
    style: cellStyle(node, styles.tableCell[node.attributes?.align ?? 'default']),
    children: renderChildren(node)
  });
}
export const tableRenderers = {
  Table: TableRenderer,
  TableHead: TableHeadRenderer,
  TableBody: TableBodyRenderer,
  TableRow: TableRowRenderer,
  TableHeaderCell: TableHeaderCellRenderer,
  TableCell: TableCellRenderer
};
//# sourceMappingURL=TableRenderers.js.map