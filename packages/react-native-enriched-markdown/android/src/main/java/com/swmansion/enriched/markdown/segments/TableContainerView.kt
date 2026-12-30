package com.swmansion.enriched.markdown.segments

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.Spannable
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.AlignmentSpan
import android.text.style.MetricAffectingSpan
import android.text.style.ReplacementSpan
import android.util.LruCache
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.FrameLayout
import androidx.core.view.ViewCompat
import com.swmansion.enriched.markdown.accessibility.AccessibilityLabels
import com.swmansion.enriched.markdown.accessibility.AccessibleMarkdownTextView
import com.swmansion.enriched.markdown.parser.MarkdownASTNode
import com.swmansion.enriched.markdown.parser.MarkdownASTNode.NodeType
import com.swmansion.enriched.markdown.renderer.Renderer
import com.swmansion.enriched.markdown.spans.ImageSpan
import com.swmansion.enriched.markdown.spans.LinkPillSpan
import com.swmansion.enriched.markdown.styles.StyleConfig
import com.swmansion.enriched.markdown.styles.TableStyle
import com.swmansion.enriched.markdown.utils.common.findEnrichedMarkdownAncestor
import com.swmansion.enriched.markdown.utils.common.layout.isLayoutRTL
import com.swmansion.enriched.markdown.utils.common.serialization.MarkdownASTSerializer
import com.swmansion.enriched.markdown.utils.text.conversion.HTMLGenerator
import com.swmansion.enriched.markdown.utils.text.extensions.replaceMathSpansWithPlaceholders
import com.swmansion.enriched.markdown.utils.text.span.ImageSpanWidthMode
import com.swmansion.enriched.markdown.utils.text.span.prepareWidthAwareSpans
import com.swmansion.enriched.markdown.utils.text.view.SelectionMenuConfig
import com.swmansion.enriched.markdown.utils.text.view.applySelectableState
import com.swmansion.enriched.markdown.utils.text.view.applySelectionColors
import com.swmansion.enriched.markdown.utils.text.view.cancelJSTouchForLinkTap
import com.swmansion.enriched.markdown.utils.text.view.createSelectionActionModeCallback
import com.swmansion.enriched.markdown.utils.text.view.setupAsMarkdownTextView
import com.swmansion.enriched.markdown.views.ClaimingHorizontalScrollView
import com.swmansion.enriched.markdown.views.ContextMenuPopup
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

class TableContainerView(
  context: Context,
  private val styleConfig: StyleConfig,
) : FrameLayout(context),
  BlockSegmentView {
  internal val tableStyle: TableStyle = styleConfig.tableStyle

  override val segmentMarginTop: Int get() = tableStyle.marginTop.toInt()
  override val segmentMarginBottom: Int get() = tableStyle.marginBottom.toInt()
  private val density = resources.displayMetrics.density
  private val isRtl = resources.isLayoutRTL()

  var allowFontScaling = true
  var maxFontSizeMultiplier = 0f
  var onLinkPress: ((String, String) -> Unit)? = null
  var onLinkLongPress: ((String) -> Unit)? = null
  var selectionMenuConfig: SelectionMenuConfig = SelectionMenuConfig()
  var selectable: Boolean = true
    private set
  private var selectionColor: Int? = null
  private var selectionHandleColor: Int? = null
  private var contextMenuItemTexts: List<String> = emptyList()
  private var onContextMenuItemPress: ((itemText: String, selectedText: String, selectionStart: Int, selectionEnd: Int) -> Unit)? = null
  var accessibilityLabels: AccessibilityLabels = AccessibilityLabels()
    set(value) {
      if (field == value) return
      field = value
      if (rowCount > 0) renderGrid(keepRows = false)
    }

  // Runtime-mutable block props read live at menu-open. See DynamicBlockProps.
  var dynamicProps: DynamicBlockProps = DynamicBlockProps()

  private val scrollView =
    ClaimingHorizontalScrollView(context).apply {
      isHorizontalScrollBarEnabled = true
      overScrollMode = View.OVER_SCROLL_NEVER
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      // A table can be cut right between two columns: the edge with more past it fades.
      isHorizontalFadingEdgeEnabled = true
      setFadingEdgeLength((EDGE_FADE_DP * density).toInt())
      addView(
        GridContainerView(context).apply {
          importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        },
      )
    }
  private val gridContainer get() = scrollView.getChildAt(0) as GridContainerView

  val rowCount: Int get() = rows.size

  fun animateNewRows(
    previousRowCount: Int,
    durationMs: Long,
  ) {
    for (row in shownRows.drop(previousRowCount)) {
      for (cell in row.cells) {
        cell.alpha = 0f
        cell
          .animate()
          .alpha(1f)
          .setDuration(durationMs)
          .start()
      }
    }
  }

  private var rows: List<TableRow> = emptyList()
  private val shownRows = ArrayList<RowViews>()
  private var shownColumnWidths = emptyList<Float>()
  private var columnCount = 0
  private var columnWidths = emptyList<Float>()
  private var rowHeights = emptyList<Float>()
  private var totalTableWidth = 0f
  private var totalTableHeight = 0f

  init {
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    addView(scrollView, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT))
  }

  fun applyTableNode(tableNode: MarkdownASTNode) {
    // A table in a streaming reply comes again with every new word. Its rows are the same but the last.
    val oldRows = rows
    var index = 0
    rows =
      tableNode.children.flatMap { section ->
        val isSectionHead = section.type == NodeType.TableHead
        section.children.filter { it.type == NodeType.TableRow }.map { row ->
          val old = oldRows.getOrNull(index++)
          if (old != null && old.isSectionHead == isSectionHead && old.node == row) old else createRow(row, isSectionHead)
        }
      }

    columnCount = rows.maxOfOrNull { it.cells.size } ?: 0

    val (widths, heights) = computeTableDimensions(rows.map { it.cells }, styleConfig, context)
    columnWidths = widths
    rowHeights = heights
    totalTableWidth = columnWidths.sum() + tableStyle.borderWidth
    totalTableHeight = rowHeights.sum() + tableStyle.borderWidth

    renderGrid()
  }

  private fun createRow(
    row: MarkdownASTNode,
    isSectionHead: Boolean,
  ) = TableRow(
    row,
    isSectionHead,
    row.children.map { cell ->
      val isHeader = isSectionHead || cell.type == NodeType.TableHeaderCell
      val align = textAlignmentFromString(cell.getAttribute("align"))
      TableCellData(
        key = CellKey(cell, isHeader),
        text = renderCellNode(cell, isHeader, align),
        plainText = extractPlainText(cell),
        markdownText = MarkdownASTSerializer.serializeTableCell(cell),
        alignment = align,
      )
    },
  )

  fun setIsSelectable(value: Boolean) {
    if (selectable == value) return
    selectable = value
    shownRows.forEach { row -> row.texts.forEach { it.applySelectionState() } }
  }

  fun setSelectionColors(selectionColor: Int?, selectionHandleColor: Int?) {
    if (this.selectionColor == selectionColor && this.selectionHandleColor == selectionHandleColor) return
    this.selectionColor = selectionColor
    this.selectionHandleColor = selectionHandleColor
    shownRows.forEach { row -> row.texts.forEach { it.applySelectionColors(selectionColor, selectionHandleColor) } }
  }

  fun setContextMenuItems(
    items: List<String>,
    onPress: (itemText: String, selectedText: String, selectionStart: Int, selectionEnd: Int) -> Unit,
  ) {
    contextMenuItemTexts = items
    onContextMenuItemPress = onPress
  }

  private fun renderCellNode(
    node: MarkdownASTNode,
    isHeader: Boolean,
    alignment: Layout.Alignment,
  ): Spannable {
    val paragraph = MarkdownASTNode(NodeType.Paragraph, children = node.children)
    val cellParagraphStyle = styleConfig.tableCellParagraphStyle(tableStyle, isHeader)
    return styleConfig
      .withParagraphOverride(cellParagraphStyle) {
        Renderer().apply { configure(styleConfig, context) }.renderContent(listOf(paragraph), onLinkPress, onLinkLongPress)
      }.apply {
        if (isNotEmpty()) {
          if (isHeader) setSpan(HeaderTypefaceSpan(styleConfig.tableHeaderTypeface ?: Typeface.DEFAULT_BOLD), 0, length, 33)
          if (alignment != Layout.Alignment.ALIGN_NORMAL) setSpan(AlignmentSpan.Standard(alignment), 0, length, 33)
        }
      }
  }

  private fun extractPlainText(node: MarkdownASTNode): String =
    if (node.type == NodeType.LineBreak) {
      " "
    } else {
      node.content + node.children.joinToString("") { extractPlainText(it) }
    }

  private fun textAlignmentFromString(align: String?): Layout.Alignment =
    when (align) {
      "center" -> Layout.Alignment.ALIGN_CENTER
      "right" -> if (isRtl) Layout.Alignment.ALIGN_NORMAL else Layout.Alignment.ALIGN_OPPOSITE
      "left" -> if (isRtl) Layout.Alignment.ALIGN_OPPOSITE else Layout.Alignment.ALIGN_NORMAL
      else -> Layout.Alignment.ALIGN_NORMAL
    }

  /** Keeps the views of the rows before the first one that changed, unless [keepRows] is off. */
  private fun renderGrid(keepRows: Boolean = true) {
    var kept = 0
    if (keepRows && columnWidths == shownColumnWidths) {
      while (kept < rows.size &&
        kept < shownRows.size &&
        shownRows[kept].row === rows[kept] &&
        shownRows[kept].height == rowHeights[kept]
      ) {
        kept++
      }
    }
    if (kept == 0) {
      gridContainer.removeAllViews()
      shownRows.clear()
    }
    while (shownRows.size > kept) {
      val gone = shownRows.removeAt(shownRows.lastIndex)
      gone.cells.forEach(gridContainer::removeView)
      gridContainer.removeView(gone.overlay)
    }
    shownColumnWidths = columnWidths
    gridContainer.configure(totalTableWidth, totalTableHeight, tableStyle)

    var yOffset = 0f
    var bodyRowIndex = 0

    rows.forEachIndexed { rowIndex, row ->
      val isHeaderRow = row.cells.firstOrNull()?.isHeader == true
      if (rowIndex >= kept) shownRows.add(addRow(row, rowIndex, isHeaderRow, bodyRowIndex, yOffset))
      if (!isHeaderRow) bodyRowIndex++
      yOffset += rowHeights[rowIndex]
    }
    gridContainer.layoutParams = LayoutParams(ceil(totalTableWidth).toInt(), ceil(totalTableHeight).toInt())
  }

  private fun addRow(
    row: TableRow,
    rowIndex: Int,
    isHeaderRow: Boolean,
    bodyRowIndex: Int,
    yOffset: Float,
  ): RowViews {
    val rowHeight = rowHeights[rowIndex]
    val rowBg =
      when {
        isHeaderRow -> tableStyle.headerBackgroundColor
        bodyRowIndex % 2 == 0 -> tableStyle.rowEvenBackgroundColor
        else -> tableStyle.rowOddBackgroundColor
      }
    val texts = ArrayList<CellTextView>(row.cells.size)

    var xOffset = if (isRtl) totalTableWidth - tableStyle.borderWidth else 0f
    val cells =
      (0 until columnCount).map { col ->
        val columnWidth = columnWidths[col]

        val cellX =
          if (isRtl) {
            xOffset -= columnWidth
            xOffset
          } else {
            xOffset
          }

        val cellBg =
          CellBackgroundView(context).apply {
            configure(rowBg, tableStyle.borderColor, tableStyle.borderWidth)
            setOnLongClickListener { view -> showContextMenu(view) }
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
          }

        gridContainer.addView(
          cellBg,
          LayoutParams(ceil(columnWidth + tableStyle.borderWidth).toInt(), ceil(rowHeight + tableStyle.borderWidth).toInt()).apply {
            leftMargin = ceil(cellX).toInt()
            topMargin = ceil(yOffset).toInt()
          },
        )

        row.cells.getOrNull(col)?.let { texts.add(addTextToCell(cellBg, it, columnWidth, rowHeight)) }
        if (!isRtl) xOffset += columnWidth
        cellBg
      }

    val overlay = addRowAccessibilityOverlay(row.cells, rowIndex, isHeaderRow, yOffset, rowHeight)
    return RowViews(row, rowHeight, overlay, cells, texts)
  }

  private fun addRowAccessibilityOverlay(
    row: List<TableCellData>,
    rowIndex: Int,
    isHeaderRow: Boolean,
    yOffset: Float,
    rowHeight: Float,
  ): View {
    val joinedContent = row.joinToString(", ") { it.plainText }
    val description =
      accessibilityLabels.tableRow
        .replace("{n}", (rowIndex + 1).toString())
        .replace("{content}", joinedContent)

    val overlay =
      View(context).apply {
        isClickable = false
        isLongClickable = false
        isFocusable = true
        ViewCompat.setScreenReaderFocusable(this, true)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
        contentDescription = description
        if (isHeaderRow) ViewCompat.setAccessibilityHeading(this, true)
      }
    gridContainer.addView(
      overlay,
      0,
      LayoutParams(
        ceil(totalTableWidth).toInt(),
        ceil(rowHeight + tableStyle.borderWidth).toInt(),
      ).apply {
        leftMargin = 0
        topMargin = ceil(yOffset).toInt()
      },
    )
    return overlay
  }

  private fun addTextToCell(
    container: CellBackgroundView,
    data: TableCellData,
    width: Float,
    height: Float,
  ): CellTextView {
    val cellTextView =
      CellTextView(context).apply {
        text = data.text
        textSize = tableStyle.fontSize / resources.displayMetrics.scaledDensity
        typeface = if (data.isHeader) styleConfig.tableHeaderTypeface else styleConfig.tableTypeface
        setTextColor(if (data.isHeader) tableStyle.headerTextColor else tableStyle.color)
        gravity =
          when (data.alignment) {
            Layout.Alignment.ALIGN_CENTER -> Gravity.CENTER_HORIZONTAL
            Layout.Alignment.ALIGN_OPPOSITE -> Gravity.END
            else -> Gravity.START
          }

      }
    val horizontalPadding = tableStyle.cellPaddingHorizontal
    val verticalPadding = tableStyle.cellPaddingVertical
    container.addView(
      cellTextView,
      LayoutParams(
        (width - horizontalPadding * 2).toInt().coerceAtLeast(1),
        (height - verticalPadding * 2).toInt().coerceAtLeast(1),
      ).apply {
        leftMargin = ceil(horizontalPadding).toInt()
        topMargin = ceil(verticalPadding).toInt()
      },
    )

    data.text
      .getSpans(0, data.text.length, ImageSpan::class.java)
      .forEach { span -> span.registerTextView(cellTextView) { scheduleImageRemeasure() } }
    LinkPillSpan.registerView(data.text, cellTextView) { scheduleImageRemeasure() }
    return cellTextView
  }

  private var imageRemeasurePending = false

  private fun scheduleImageRemeasure() {
    if (imageRemeasurePending) return
    imageRemeasurePending = true
    post {
      imageRemeasurePending = false
      remeasureForImageLoad()
    }
  }

  private fun remeasureForImageLoad() {
    if (rows.isEmpty()) return
    val (widths, heights) = computeTableDimensions(rows.map { it.cells }, styleConfig, context)
    if (widths == columnWidths && heights == rowHeights) return

    columnWidths = widths
    rowHeights = heights
    totalTableWidth = columnWidths.sum() + tableStyle.borderWidth
    totalTableHeight = rowHeights.sum() + tableStyle.borderWidth
    renderGrid()
    requestLayout()

    findEnrichedMarkdownAncestor()?.onImageLayoutChanged()
  }

  override fun onMeasure(
    widthSpec: Int,
    heightSpec: Int,
  ) {
    val measuredWidth = MeasureSpec.getSize(widthSpec)
    val measuredHeight = ceil(totalTableHeight).toInt()
    scrollView.measure(
      MeasureSpec.makeMeasureSpec(measuredWidth, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(measuredHeight, MeasureSpec.EXACTLY),
    )
    setMeasuredDimension(measuredWidth, measuredHeight)
  }

  override fun onLayout(
    changed: Boolean,
    left: Int,
    top: Int,
    right: Int,
    bottom: Int,
  ) {
    val viewWidth = right - left
    val overhang = max(ceil(tableStyle.horizontalOverflow.toDouble()).toInt(), 0)
    val contentWidth = viewWidth - overhang * 2
    val tableOverflows = totalTableWidth > contentWidth

    scrollView.setPadding(overhang, 0, overhang, 0)
    scrollView.clipToPadding = !tableOverflows
    scrollView.isHorizontalScrollBarEnabled = tableOverflows

    scrollView.layout(0, 0, viewWidth, bottom - top)

    gridContainer.translationX =
      if (tableStyle.align.isNotEmpty() && !tableOverflows) {
        val freeSpace = max(contentWidth - totalTableWidth, 0f)
        val desiredLeft =
          overhang +
            when (tableStyle.align) {
              "center" -> freeSpace / 2f
              "right" -> freeSpace
              else -> 0f
            }
        desiredLeft - gridContainer.left
      } else {
        0f
      }

    if (isRtl) {
      val effectiveWidth = if (tableOverflows) contentWidth.toFloat() else viewWidth.toFloat()
      if (totalTableWidth > effectiveWidth) {
        scrollView.scrollTo((totalTableWidth - effectiveWidth).toInt(), 0)
      }
    }
  }

  private fun showContextMenu(anchor: View): Boolean {
    if (!dynamicProps.enableBlockContextMenu) return false
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    ContextMenuPopup.show(anchor, this) {
      item(ContextMenuPopup.Icon.COPY, dynamicProps.copyLabel) {
        val plainText = rows.joinToString("\n") { row -> row.cells.joinToString("\t") { it.plainText } }
        if (plainText.isNotEmpty()) {
          val displayMetrics = context.resources.displayMetrics
          val tableRows =
            rows.map { row ->
              row.cells.map { cell -> Triple(cell.text as CharSequence, cell.isHeader, cell.alignment) }
            }
          val html = HTMLGenerator.generateTableHTML(tableRows, styleConfig, displayMetrics.scaledDensity, displayMetrics.density)
          clipboard.setPrimaryClip(ClipData.newHtmlText("Table", plainText, html))
        }
      }
      item(ContextMenuPopup.Icon.DOCUMENT, dynamicProps.copyAsMarkdownLabel) {
        val tableMarkdown = buildMarkdownFromRows()
        if (tableMarkdown.isNotEmpty()) clipboard.setPrimaryClip(ClipData.newPlainText("Table", tableMarkdown))
      }
    }
    return true
  }

  private fun buildMarkdownFromRows(): String =
    rows.joinToString("") { row ->
      val line = "| ${row.cells.joinToString(" | ") { it.markdownText }} |\n"
      if (row.cells.firstOrNull()?.isHeader == true) {
        val sep = "| ${row.cells.joinToString(" | ") {
          when (it.alignment) {
            Layout.Alignment.ALIGN_CENTER -> ":---:"
            Layout.Alignment.ALIGN_OPPOSITE -> "---:"
            else -> "---"
          }
        }} |\n"
        line + sep
      } else {
        line
      }
    }

  companion object {
    private const val EDGE_FADE_DP = 28

    private class HeaderTypefaceSpan(
      private val typeface: Typeface,
    ) : MetricAffectingSpan() {
      override fun updateDrawState(paint: TextPaint) {
        paint.typeface = typeface
      }

      override fun updateMeasureState(paint: TextPaint) {
        paint.typeface = typeface
      }
    }

    private fun cellHasBlockImage(text: CharSequence): Boolean {
      val spanned = text as? Spanned ?: return false
      return spanned.getSpans(0, spanned.length, ImageSpan::class.java).any { !it.isInline }
    }

    // A streaming table is measured again with every new word: here first, then by its view. Only
    // the last row is new then. A table of more cells than this is measured whole each time.
    private const val MAX_KEPT_CELLS = 1024

    private class CellSizes {
      val widths = LruCache<CellKey, Float>(MAX_KEPT_CELLS)
      val heights = LruCache<Pair<CellKey, Int>, Float>(MAX_KEPT_CELLS)
    }

    private val cellSizes = LruCache<List<Any>, CellSizes>(4)

    private fun cellSizesOf(config: StyleConfig): CellSizes {
      val textStyles =
        listOf(
          config.tableStyle,
          config.paragraphStyle,
          config.linkStyle,
          config.linkVariants,
          config.strongStyle,
          config.emphasisStyle,
          config.strikethroughStyle,
          config.underlineStyle,
          config.codeStyle,
          config.spoilerStyle,
          config.superscriptStyle,
          config.subscriptStyle,
          config.highlightStyle,
        )
      return cellSizes.get(textStyles) ?: CellSizes().also { cellSizes.put(textStyles, it) }
    }

    /** Pictures, pills and formulas can change size after the text is there. */
    private fun hasFixedSize(text: CharSequence): Boolean =
      text !is Spanned || text.getSpans(0, text.length, ReplacementSpan::class.java).isEmpty()

    private inline fun <K : Any> LruCache<K, Float>.getOrMeasure(
      key: K,
      cell: SizedCell,
      measure: () -> Float,
    ): Float = get(key) ?: measure().also { if (hasFixedSize(cell.text)) put(key, it) }

    private fun computeTableDimensions(
      rows: List<List<SizedCell>>,
      config: StyleConfig,
      context: Context,
    ): Pair<List<Float>, List<Float>> {
      val style = config.tableStyle
      val density = context.resources.displayMetrics.density
      val (minColumnWidth, maxColumnWidth) = 60f * density to 300f * density
      val (horizontalPadding, verticalPadding) = style.cellPaddingHorizontal * 2 to style.cellPaddingVertical * 2
      val paint =
        TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
          textSize = style.fontSize
          typeface = config.tableTypeface
        }

      val sizes = cellSizesOf(config)

      val columnWidths = FloatArray(rows.maxOfOrNull { it.size } ?: 0)
      rows.forEach { row ->
        row.forEachIndexed { colIndex, cell ->
          val cellWidth =
            sizes.widths.getOrMeasure(cell.key, cell) {
              val cellText = cell.text
              // Images are sized in the row pass below, once the column width is known.
              prepareWidthAwareSpans(cellText, maxColumnWidth.toInt(), ImageSpanWidthMode.NONE)
              val layout =
                StaticLayout.Builder
                  .obtain(cellText, 0, cellText.length, paint, maxColumnWidth.toInt())
                  .setIncludePad(false)
                  .build()
              val textWidth: Float = (0 until layout.lineCount).maxOfOrNull { line -> layout.getLineWidth(line) } ?: 0f
              val effectiveWidth = if (cellHasBlockImage(cellText)) maxColumnWidth else ceil(textWidth)
              min(max(effectiveWidth + horizontalPadding, minColumnWidth), maxColumnWidth + horizontalPadding)
            }
          columnWidths[colIndex] = max(columnWidths[colIndex], cellWidth)
        }
      }

      val rowHeights =
        rows.map { row ->
          row
            .mapIndexed { colIndex, cell ->
              val contentWidth = (columnWidths[colIndex] - horizontalPadding).toInt().coerceAtLeast(1)
              sizes.heights.getOrMeasure(Pair(cell.key, contentWidth), cell) {
                val cellText = cell.text
                prepareWidthAwareSpans(cellText, contentWidth)
                val layout =
                  StaticLayout.Builder
                    .obtain(
                      cellText,
                      0,
                      cellText.length,
                      paint,
                      contentWidth,
                    ).setIncludePad(false)
                    .build()
                ceil(layout.height.toFloat()) + verticalPadding
              }
            }.maxOfOrNull { it } ?: 0f
        }
      return columnWidths.toList() to rowHeights
    }

    fun measureTableNodeHeight(
      node: MarkdownASTNode,
      config: StyleConfig,
      context: Context,
    ): Float {
      val tableStyle = config.tableStyle
      val headerTypeface = config.tableHeaderTypeface ?: Typeface.DEFAULT_BOLD

      class MeasuredCell(
        override val key: CellKey,
      ) : SizedCell {
        override val text by lazy(LazyThreadSafetyMode.NONE) {
          val paragraph = MarkdownASTNode(NodeType.Paragraph, children = key.node.children)
          val cellParagraphStyle = config.tableCellParagraphStyle(tableStyle, key.isHeader)
          val styledText =
            config.withParagraphOverride(cellParagraphStyle) {
              Renderer()
                .apply { configure(config, context) }
                .renderContent(listOf(paragraph), null, null)
            }
          styledText.replaceMathSpansWithPlaceholders(context)
          if (key.isHeader && styledText.isNotEmpty()) {
            styledText.setSpan(HeaderTypefaceSpan(headerTypeface), 0, styledText.length, 33)
          }
          styledText
        }
      }

      val rows =
        node.children.flatMap { section ->
          section.children.filter { it.type == NodeType.TableRow }.map { row ->
            row.children.map { cell ->
              MeasuredCell(CellKey(cell, section.type == NodeType.TableHead || cell.type == NodeType.TableHeaderCell))
            }
          }
        }
      if (rows.isEmpty()) return 0f
      val (_, heights) = computeTableDimensions(rows, config, context)
      return heights.sum() + tableStyle.borderWidth
    }
  }

  private class GridContainerView(
    context: Context,
  ) : FrameLayout(context) {
    private var radius = 0f
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val path = Path()
    private val rect = RectF()

    init {
      layoutDirection = View.LAYOUT_DIRECTION_LTR
    }

    fun configure(
      tableWidth: Float,
      tableHeight: Float,
      style: TableStyle,
    ) {
      radius = style.borderRadius
      paint.color = style.borderColor
      paint.strokeWidth = style.borderWidth
    }

    override fun dispatchDraw(canvas: Canvas) {
      rect.set(0f, 0f, width.toFloat(), height.toFloat())
      if (radius > 0f) {
        path.apply {
          reset()
          addRoundRect(rect, radius, radius, Path.Direction.CW)
        }
        canvas.save()
        canvas.clipPath(path)
        super.dispatchDraw(canvas)
        canvas.restore()
        val halfStroke = paint.strokeWidth / 2
        rect.inset(halfStroke, halfStroke)
        canvas.drawRoundRect(rect, radius, radius, paint)
      } else {
        super.dispatchDraw(canvas)
        canvas.drawRect(rect, paint)
      }
    }
  }

  private class CellBackgroundView(
    context: Context,
  ) : FrameLayout(context) {
    private val backgroundPaint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }

    fun configure(
      backgroundColor: Int,
      borderColor: Int,
      borderWidth: Float,
    ) {
      backgroundPaint.color = backgroundColor
      borderPaint.color = borderColor
      borderPaint.strokeWidth = borderWidth
    }

    override fun dispatchDraw(canvas: Canvas) {
      canvas.drawRect(0f, 0f, width.toFloat(), height.toFloat(), backgroundPaint)
      if (borderPaint.strokeWidth > 0f) {
        val halfStroke = borderPaint.strokeWidth / 2
        canvas.drawRect(halfStroke, halfStroke, width.toFloat() - halfStroke, height.toFloat() - halfStroke, borderPaint)
      }
      super.dispatchDraw(canvas)
    }
  }

  private inner class CellTextView(
    context: Context,
  ) : AccessibleMarkdownTextView(context) {
    init {
      setupAsMarkdownTextView()
      setPadding(0, 0, 0, 0)
      includeFontPadding = false
      layoutDirection = View.LAYOUT_DIRECTION_LOCALE
      textDirection = View.TEXT_DIRECTION_LOCALE
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
      customSelectionActionModeCallback =
        createSelectionActionModeCallback(
          this,
          getCustomItemTexts = { contextMenuItemTexts },
          getSelectionMenuConfig = { selectionMenuConfig },
          onCustomItemPress = { itemText, selectedText, start, end ->
            onContextMenuItemPress?.invoke(itemText, selectedText, start, end)
          },
        )
      applySelectionState()
      applySelectionColors(selectionColor, selectionHandleColor)
    }

    fun applySelectionState() {
      applySelectableState(selectable)
      setOnLongClickListener(if (selectable) null else { view -> showContextMenu(view) })
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
      val result = super.onTouchEvent(event)
      if (event.action == MotionEvent.ACTION_DOWN) cancelJSTouchForLinkTap(event)
      return result
    }
  }

  /** What the size of a cell depends on, beside the style and the width of its column. */
  private data class CellKey(
    val node: MarkdownASTNode,
    val isHeader: Boolean,
  )

  private interface SizedCell {
    val key: CellKey
    val text: CharSequence
  }

  private class TableCellData(
    override val key: CellKey,
    override val text: Spannable,
    val plainText: String,
    val markdownText: String,
    val alignment: Layout.Alignment,
  ) : SizedCell {
    val isHeader get() = key.isHeader
  }

  private class TableRow(
    val node: MarkdownASTNode,
    val isSectionHead: Boolean,
    val cells: List<TableCellData>,
  )

  private class RowViews(
    val row: TableRow,
    val height: Float,
    val overlay: View,
    val cells: List<CellBackgroundView>,
    val texts: List<CellTextView>,
  )
}
