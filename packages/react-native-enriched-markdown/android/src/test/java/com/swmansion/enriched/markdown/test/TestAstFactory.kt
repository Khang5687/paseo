package com.swmansion.enriched.markdown.test

import com.swmansion.enriched.markdown.parser.MarkdownASTNode
import com.swmansion.enriched.markdown.parser.MarkdownASTNode.NodeType

object TestAstFactory {
  fun paragraph(vararg children: MarkdownASTNode): MarkdownASTNode = MarkdownASTNode(NodeType.Paragraph, children = children.toList())

  fun text(content: String): MarkdownASTNode = MarkdownASTNode(NodeType.Text, content = content)

  fun latexMathInline(latex: String): MarkdownASTNode = MarkdownASTNode(NodeType.LatexMathInline, content = latex)

  fun latexMathDisplay(latex: String): MarkdownASTNode = MarkdownASTNode(NodeType.LatexMathDisplay, content = latex)

  /** An ordered list; [start] is the first number, as md4c reports it. */
  fun orderedList(
    vararg items: MarkdownASTNode,
    start: Int? = null,
  ): MarkdownASTNode =
    MarkdownASTNode(
      type = NodeType.OrderedList,
      attributes = start?.let { mapOf("start" to it.toString()) }.orEmpty(),
      children = items.toList(),
    )

  fun unorderedList(vararg items: MarkdownASTNode): MarkdownASTNode = MarkdownASTNode(NodeType.UnorderedList, children = items.toList())

  fun listItem(vararg children: MarkdownASTNode): MarkdownASTNode = MarkdownASTNode(NodeType.ListItem, children = children.toList())

  /** A GFM task-list item, what md4c produces for `- [ ]` / `- [x]`. */
  fun taskListItem(
    checked: Boolean,
    vararg children: MarkdownASTNode,
  ): MarkdownASTNode =
    MarkdownASTNode(
      type = NodeType.ListItem,
      attributes = mapOf("isTask" to "true", "taskChecked" to checked.toString()),
      children = children.toList(),
    )

  /** A table whose first row is its head; each row is its cells. */
  fun table(vararg rows: List<MarkdownASTNode>): MarkdownASTNode {
    fun row(
      cells: List<MarkdownASTNode>,
      type: NodeType,
    ) = MarkdownASTNode(NodeType.TableRow, children = cells.map { MarkdownASTNode(type, children = listOf(it)) })
    return MarkdownASTNode(
      NodeType.Table,
      children =
        listOf(
          MarkdownASTNode(NodeType.TableHead, children = listOf(row(rows.first(), NodeType.TableHeaderCell))),
          MarkdownASTNode(NodeType.TableBody, children = rows.drop(1).map { row(it, NodeType.TableCell) }),
        ),
    )
  }
}
