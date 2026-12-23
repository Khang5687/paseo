"use strict";

import { tableBodyRowStyle } from "../styles.js";
import { extractNodeText } from "../utils.js";
import { jsx as _jsx } from "react/jsx-runtime";
function longestLinkWord(node) {
  const words = node.type === 'Link' ? extractNodeText(node).split(/\s+/).map(word => word.length) : node.children?.map(longestLinkWord);
  return Math.max(0, ...(words ?? []));
}

/**
 * A link may break between any two characters, so it asks for no width and the other columns
 * squeeze it to a few letters a line. Its column keeps the longest word whole, up to 120px; the
 * table scrolls sideways from there. The widest letters take about 1.6ch.
 */
function cellStyle(node, style) {
  const letters = longestLinkWord(node);
  if (letters === 0) return style;
  return {
    ...style,
    minWidth: `min(120px, ${letters * 1.6}ch)`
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