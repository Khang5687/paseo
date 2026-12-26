#import "ENRMCodeBlockContainerView.h"
#import "ENRMCodeBlockContent.h"
#import "ENRMCodeBlockHighlighter.h"
#import "ENRMHorizontalScrollView.h"
#import "MarkdownASTNode.h"
#import "PasteboardUtils.h"
#if TARGET_OS_OSX
#import "ENRMMenuAction.h"
#endif

// Block segment view for fenced code blocks (see SegmentRenderer.m):
// a fixed header bar (language name, copy button) above a horizontally
// scrolling, non-wrapping code pane. On iOS the container's layer is the
// background and border, and a header view draws label and divider; on macOS
// the container's drawRect: draws all four. Syntax coloring comes from the
// ENRMCodeBlockHighlighter seam and falls back to plain text. The box
// visuals must stay in sync with the commonmark flavor's CodeBlockBackground.
//
// measureHeight: must stay in sync with the drawn content: it uses the
// unconstrained bounding rect of the same attributed string and the same
// header metrics, so the reported height matches the drawn height. Since
// lines never wrap, the height is independent of the available width.

static const CGFloat kENRMHeaderLabelScale = 0.85;
// The copy glyph's box as a multiple of the code font size; Android uses the same
// scale. Sized independently of the language label so the two never couple.
static const CGFloat kENRMHeaderIconScale = 1.08;
static const CGFloat kENRMHeaderSecondaryAlpha = 0.6;
static const CGFloat kENRMHeaderDividerAlpha = 0.2;

// Lucide's Copy icon, the glyph the app's own copy controls use, on its 24-unit
// grid with its 2-unit stroke. Copyright Lucide Icons and Contributors (ISC); see COPY-ICON-LICENSE.
static void ENRMDrawCopyIcon(CGContextRef context, CGFloat size)
{
  CGContextScaleCTM(context, size / 24.0, size / 24.0);
  CGContextSetLineWidth(context, 2);
  CGContextSetLineCap(context, kCGLineCapRound);
  CGContextSetLineJoin(context, kCGLineJoinRound);
  CGContextSetRGBStrokeColor(context, 0, 0, 0, 1);
  CGMutablePathRef path = CGPathCreateMutable();
  CGPathAddRoundedRect(path, NULL, CGRectMake(8, 8, 14, 14), 2, 2);
  CGPathMoveToPoint(path, NULL, 4, 16);
  CGPathAddCurveToPoint(path, NULL, 2.9, 16, 2, 15.1, 2, 14);
  CGPathAddLineToPoint(path, NULL, 2, 4);
  CGPathAddCurveToPoint(path, NULL, 2, 2.9, 2.9, 2, 4, 2);
  CGPathAddLineToPoint(path, NULL, 14, 2);
  CGPathAddCurveToPoint(path, NULL, 15.1, 2, 16, 2.9, 16, 4);
  CGContextAddPath(context, path);
  CGContextStrokePath(context);
  CGPathRelease(path);
}

// Height geometry and code-run construction shared by the instance layout path
// and the view-free measureHeightForCodeBlockNode:, so the two cannot drift.

static CGFloat ENRMCodeBlockContentInset(StyleConfig *config)
{
  return [config codeBlockPadding] + [config codeBlockBorderWidth];
}

#if !TARGET_OS_OSX
static UIFont *ENRMCodeBlockHeaderFont(StyleConfig *config)
{
  return [UIFont systemFontOfSize:[config codeBlockFont].pointSize * kENRMHeaderLabelScale weight:UIFontWeightMedium];
}

static CGFloat ENRMCodeBlockHeaderLabelLineHeight(UIFont *headerFont)
{
  return ceil(UIFontLineHeight(headerFont));
}
#else
static NSFont *ENRMCodeBlockHeaderFont(StyleConfig *config)
{
  return [NSFont systemFontOfSize:[config codeBlockFont].pointSize * kENRMHeaderLabelScale weight:NSFontWeightMedium];
}

static CGFloat ENRMCodeBlockHeaderLabelLineHeight(NSFont *headerFont)
{
  return ceil(UIFontLineHeight(headerFont));
}
#endif

static NSAttributedString *ENRMCodeBlockPlainAttributedCode(NSString *code, StyleConfig *config)
{
  if (code.length == 0) {
    return [[NSAttributedString alloc] initWithString:@""];
  }
  NSMutableAttributedString *attributed = [[NSMutableAttributedString alloc] initWithString:code];
  ENRMApplyCodeBlockTextAttributes(attributed, NSMakeRange(0, attributed.length), config);
  return attributed;
}

// Per-line height applied to the code text (see ENRMApplyCodeBlockTextAttributes):
// when a code block line height is configured every line fragment is exactly that
// tall; otherwise the font's natural line height is used.
static CGFloat ENRMCodeBlockPerLineHeight(StyleConfig *config)
{
  CGFloat lineHeight = [config codeBlockLineHeight];
  return lineHeight > 0 ? lineHeight : ceil(UIFontLineHeight([config codeBlockFont]));
}

// Analytic code height: lines never wrap and each fragment is a fixed height, so
// the laid-out height is simply lineCount * perLineHeight. No text layout needed,
// which is what boundingRectWithSize used to do on the whole block.
static CGFloat ENRMCodeBlockCodeHeight(NSString *code, StyleConfig *config)
{
  if (code.length == 0) {
    return 0;
  }
  __block NSUInteger lineCount = 0;
  [code enumerateSubstringsInRange:NSMakeRange(0, code.length)
                           options:NSStringEnumerationByLines | NSStringEnumerationSubstringNotRequired
                        usingBlock:^(NSString *_Nullable substring, NSRange substringRange, NSRange enclosingRange,
                                     BOOL *stop) { lineCount++; }];
  if (lineCount == 0) {
    lineCount = 1;
  }
  return ceil(lineCount * ENRMCodeBlockPerLineHeight(config));
}

// Used only to pick the scroll indicator style for the code pane, so the
// indicator stays visible on dark code block backgrounds without affecting
// any other scroll view.
static BOOL ENRMColorIsDark(RCTUIColor *color)
{
  if (!color) {
    return NO;
  }
  CGFloat r = 0, g = 0, b = 0, a = 0;
#if !TARGET_OS_OSX
  if (![color getRed:&r green:&g blue:&b alpha:&a]) {
    CGFloat white = 0;
    if (![color getWhite:&white alpha:&a]) {
      return NO;
    }
    r = g = b = white;
  }
#else
  NSColor *rgb = [color colorUsingColorSpace:[NSColorSpace sRGBColorSpace]];
  if (!rgb) {
    return NO;
  }
  [rgb getRed:&r green:&g blue:&b alpha:&a];
#endif
  return (0.299 * r + 0.587 * g + 0.114 * b) < 0.5;
}

// A growing block gets its code again many times a second. Its lines sit in views of this many, one
// under the other, so that only the last one is laid out and drawn again.
static const NSUInteger kENRMCodeLinesPerView = 40;

static NSArray<NSAttributedString *> *ENRMCodeBlockParts(NSAttributedString *_Nullable code)
{
  NSMutableArray<NSAttributedString *> *parts = [NSMutableArray array];
  NSString *text = code.string;
  NSUInteger partStart = 0;
  NSUInteger lineStart = 0;
  NSUInteger lineCount = 0;
  while (lineStart < text.length) {
    NSUInteger nextLine = 0;
    NSUInteger lineEnd = 0;
    [text getLineStart:NULL end:&nextLine contentsEnd:&lineEnd forRange:NSMakeRange(lineStart, 0)];
    lineCount++;
    // A part never ends on an empty line: TextKit sizes one at the end of a text on its own terms.
    if (nextLine < text.length && lineCount >= kENRMCodeLinesPerView && lineEnd > lineStart) {
      [parts addObject:[code attributedSubstringFromRange:NSMakeRange(partStart, lineEnd - partStart)]];
      partStart = nextLine;
      lineCount = 0;
    }
    lineStart = nextLine;
  }
  if (partStart < text.length) {
    [parts addObject:[code attributedSubstringFromRange:NSMakeRange(partStart, text.length - partStart)]];
  }
  return parts;
}

// Some lines of the code. Draws them unwrapped at a fixed origin.
//
// The TextKit stack (storage/layout manager/container) is built and laid out
// once, when attributedCode is set, then cached: drawRect: only paints the
// already-computed glyphs, so scrolling and redraws never re-lay-out. This is
// the same rendering path drawAtPoint used internally, so output is identical,
// but the layout is no longer thrown away on every draw. The container is
// unbounded (lines never wrap) with zero line-fragment padding and font leading
// disabled, matching the NSStringDrawing origin the block used before.
@interface ENRMCodeBlockPartView : RCTUIView
@property (nonatomic, strong, nullable) NSAttributedString *attributedCode;
@property (nonatomic, assign) CGPoint textOrigin;
@property (nonatomic, readonly) CGSize usedSize;
@end

@implementation ENRMCodeBlockPartView {
  NSTextStorage *_textStorage;
  NSLayoutManager *_layoutManager;
  NSTextContainer *_textContainer;
}

- (instancetype)initWithFrame:(CGRect)frame
{
  self = [super initWithFrame:frame];
#if !TARGET_OS_OSX
  self.backgroundColor = [UIColor clearColor];
  self.contentMode = UIViewContentModeRedraw;
  self.userInteractionEnabled = NO;
#endif
  return self;
}

#if TARGET_OS_OSX
- (BOOL)isFlipped
{
  return YES;
}

- (NSView *)hitTest:(NSPoint)point
{
  return nil;
}
#endif

- (void)redraw
{
#if !TARGET_OS_OSX
  [self setNeedsDisplay];
#else
  [self setNeedsDisplay:YES];
#endif
}

- (void)setAttributedCode:(nullable NSAttributedString *)attributedCode
{
  _attributedCode = attributedCode;
  _textStorage = [[NSTextStorage alloc] initWithAttributedString:attributedCode];
  _layoutManager = [[NSLayoutManager alloc] init];
  _layoutManager.usesFontLeading = ENRMLayoutManagerUsesFontLeading;
  _textContainer = [[NSTextContainer alloc] initWithSize:CGSizeMake(CGFLOAT_MAX, CGFLOAT_MAX)];
  _textContainer.lineFragmentPadding = 0;
  _textContainer.maximumNumberOfLines = 0;
  [_layoutManager addTextContainer:_textContainer];
  [_textStorage addLayoutManager:_layoutManager];
  [_layoutManager ensureLayoutForTextContainer:_textContainer];
  _usedSize = [_layoutManager usedRectForTextContainer:_textContainer].size;
  [self redraw];
}

- (void)setTextOrigin:(CGPoint)textOrigin
{
  if (CGPointEqualToPoint(_textOrigin, textOrigin)) {
    return;
  }
  _textOrigin = textOrigin;
  [self redraw];
}

- (void)drawRect:(CGRect)rect
{
  // Only paint the glyphs intersecting the dirty rect. The rect is in view
  // space, the layout in container space.
  CGRect boundingRect = CGRectOffset(rect, -self.textOrigin.x, -self.textOrigin.y);
  NSRange glyphRange = [_layoutManager glyphRangeForBoundingRect:boundingRect inTextContainer:_textContainer];
  [_layoutManager drawGlyphsForGlyphRange:glyphRange atPoint:self.textOrigin];
}

@end

// Scrollable code pane content: the code in ENRMCodeBlockPartViews. The hosting
// ENRMCodeBlockContainerView draws everything else.
@interface ENRMCodeBlockContentView : RCTUIView
@property (nonatomic, strong, nullable) NSAttributedString *attributedCode;
// Laid-out content width, for the horizontal scroll extent. Free once the
// parts are laid out; no separate measurement pass.
@property (nonatomic, readonly) CGFloat usedWidth;
#if TARGET_OS_OSX
@property (nonatomic, copy, nullable) NSMenu * (^menuProvider)(void);
#endif
- (void)layoutPartsFromOrigin:(CGPoint)origin;
@end

@implementation ENRMCodeBlockContentView {
  NSMutableArray<ENRMCodeBlockPartView *> *_partViews;
}

#if TARGET_OS_OSX
- (BOOL)isFlipped
{
  return YES;
}

- (NSMenu *)menuForEvent:(NSEvent *)event
{
  return self.menuProvider ? self.menuProvider() : [super menuForEvent:event];
}
#endif

- (void)setAttributedCode:(nullable NSAttributedString *)attributedCode
{
  _attributedCode = attributedCode;
  _partViews = _partViews ?: [NSMutableArray array];
  NSArray<NSAttributedString *> *parts = ENRMCodeBlockParts(attributedCode);
  while (_partViews.count > parts.count) {
    [_partViews.lastObject removeFromSuperview];
    [_partViews removeLastObject];
  }
  _usedWidth = 0;
  for (NSUInteger i = 0; i < parts.count; i++) {
    if (i == _partViews.count) {
      ENRMCodeBlockPartView *view = [[ENRMCodeBlockPartView alloc] initWithFrame:CGRectZero];
      [_partViews addObject:view];
      [self addSubview:view];
    }
    ENRMCodeBlockPartView *view = _partViews[i];
    if (![parts[i] isEqualToAttributedString:view.attributedCode]) {
      view.attributedCode = parts[i];
    }
    _usedWidth = MAX(_usedWidth, ceil(view.usedSize.width));
  }
}

- (void)layoutPartsFromOrigin:(CGPoint)origin
{
  // Glyphs can reach out of their line, so each view covers the padding around its lines as well.
  CGFloat bleed = MIN(origin.x, origin.y);
  CGFloat left = floor(origin.x - bleed);
  CGFloat y = origin.y;
  for (ENRMCodeBlockPartView *view in _partViews) {
    // The view sits on whole points, the text where it would be in one view for all lines.
    CGFloat top = floor(y - bleed);
    CGSize size = view.usedSize;
    view.textOrigin = CGPointMake(origin.x - left, y - top);
    view.frame = CGRectMake(left, top, ceil(origin.x - left + size.width + bleed), ceil(y - top + size.height + bleed));
    y += size.height;
  }
}

@end

#if !TARGET_OS_OSX
@interface ENRMCodeBlockContainerView () <UIContextMenuInteractionDelegate, UIGestureRecognizerDelegate>
- (void)drawHeader;
@end

// The line of the language. The box around the code is a layer without a picture of its own: painting
// one as high as the block for each new line is what made a long block slow.
@interface ENRMCodeBlockHeaderView : UIView
@end

@implementation ENRMCodeBlockHeaderView

- (void)drawRect:(CGRect)rect
{
  [(ENRMCodeBlockContainerView *)self.superview drawHeader];
}

@end
#endif

@implementation ENRMCodeBlockContainerView {
  NSAttributedString *_attributedCode;
  NSString *_cachedCode;
  NSString *_cachedLanguage;
  NSString *_displayLanguage;
  NSString *_fenceChar;
  ENRMHorizontalScrollView *_scrollView;
  ENRMCodeBlockContentView *_codeContentView;
  CGSize _codeSize;
  CGFloat _headerLabelLineHeight;
  NSAttributedString *_languageLabel;
  CGSize _languageLabelSize;
#if !TARGET_OS_OSX
  UIFont *_headerFont;
  UIButton *_copyButton;
  UITapGestureRecognizer *_tapRecognizer;
  ENRMCodeBlockHeaderView *_headerView;
#else
  NSFont *_headerFont;
  NSButton *_copyButton;
#endif
}

+ (CGFloat)headerCopyBandHeightForConfig:(StyleConfig *)config
{
  return ENRMCodeBlockContentInset(config) + ENRMCodeBlockHeaderLabelLineHeight(ENRMCodeBlockHeaderFont(config));
}

+ (ENRMHeaderCopyButton *)headerCopyButtonForConfig:(StyleConfig *)config target:(id)target action:(SEL)action
{
#if !TARGET_OS_OSX
  UIButton *button = [UIButton buttonWithType:UIButtonTypeSystem];
  CGFloat size = [config codeBlockFont].pointSize * kENRMHeaderIconScale;
  UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:CGSizeMake(size, size)];
  UIImage *image = [renderer imageWithActions:^(UIGraphicsImageRendererContext *context) {
    ENRMDrawCopyIcon(context.CGContext, size);
  }];
  [button setImage:[image imageWithRenderingMode:UIImageRenderingModeAlwaysTemplate] forState:UIControlStateNormal];
  button.tintColor = [[config codeBlockColor] colorWithAlphaComponent:kENRMHeaderSecondaryAlpha];
  [button addTarget:target action:action forControlEvents:UIControlEventTouchUpInside];
#else
  CGFloat size = [config codeBlockFont].pointSize * kENRMHeaderIconScale;
  NSImage *copyImage = [NSImage imageWithSize:NSMakeSize(size, size) flipped:YES drawingHandler:^BOOL(NSRect rect) {
    ENRMDrawCopyIcon(NSGraphicsContext.currentContext.CGContext, size);
    return YES;
  }];
  copyImage.template = YES;
  NSButton *button = [NSButton buttonWithImage:copyImage target:target action:action];
  button.bordered = NO;
  button.contentTintColor = [[config codeBlockColor] colorWithAlphaComponent:kENRMHeaderSecondaryAlpha];
#endif
  return button;
}

+ (void)layoutHeaderCopyButton:(ENRMHeaderCopyButton *)button width:(CGFloat)width config:(StyleConfig *)config
{
  CGFloat headerH = [self headerCopyBandHeightForConfig:config];
  CGFloat inset = ENRMCodeBlockContentInset(config);
  CGFloat iconWidth = button.intrinsicContentSize.width;
  if (iconWidth <= 0 || iconWidth > headerH) {
    iconWidth = headerH;
  }
  CGFloat iconSlack = (headerH - iconWidth) / 2;
  CGFloat buttonLeft = MAX(width - inset - headerH + iconSlack, 0);
  CGFloat headerCenterY = (headerH + inset / 2) / 2;
  CGFloat buttonTop = MAX(headerCenterY - headerH / 2, 0);
  button.frame = CGRectMake(buttonLeft, buttonTop, headerH, headerH);
}

- (void)setPending:(BOOL)pending
{
  if (_pending == pending) {
    return;
  }
  _pending = pending;
  // Header stays visible while streaming; only copying is held back.
  _copyButton.enabled = !pending;
  // The reconciler can reuse an unchanged block without re-applying the node, so
  // re-derive here to pick up highlighting once the block closes.
  [self rebuildAttributedCode];
#if !TARGET_OS_OSX
  [self setNeedsLayout];
#else
  self.needsLayout = YES;
  [self setNeedsDisplay:YES];
#endif
}

- (instancetype)initWithConfig:(StyleConfig *)config
{
  self = [super initWithFrame:CGRectZero];
  if (self) {
    _config = config;
    _cachedCode = @"";
    _fenceChar = @"`";
    _dynamicProps = [[ENRMDynamicBlockProps alloc] init];
    _headerFont = ENRMCodeBlockHeaderFont(config);
    _headerLabelLineHeight = ENRMCodeBlockHeaderLabelLineHeight(_headerFont);
#if !TARGET_OS_OSX
    [self setupBox];
#else
    self.backgroundColor = [RCTUIColor clearColor];
#endif
    [self setupScrollView];

#if !TARGET_OS_OSX
    self.isAccessibilityElement = YES;

    UIContextMenuInteraction *contextMenu = [[UIContextMenuInteraction alloc] initWithDelegate:self];
    [self addInteraction:contextMenu];

    _copyButton = [ENRMCodeBlockContainerView headerCopyButtonForConfig:config
                                                                 target:self
                                                                 action:@selector(copyCodeToPasteboard)];
    [self addSubview:_copyButton];

    _tapRecognizer = [[UITapGestureRecognizer alloc] initWithTarget:self action:@selector(handleCodeBlockTap:)];
    _tapRecognizer.delegate = self;
    [self addGestureRecognizer:_tapRecognizer];
#else
    _copyButton = [ENRMCodeBlockContainerView headerCopyButtonForConfig:config
                                                                 target:self
                                                                 action:@selector(copyCodeToPasteboard)];
    [self addSubview:_copyButton];
#endif
  }
  return self;
}

#if !TARGET_OS_OSX
// The config changes in place when the app goes from light to dark, also while the block grows.
- (void)styleBox
{
  CGFloat borderWidth = [_config codeBlockBorderWidth];
  CGFloat radius = [_config codeBlockBorderRadius];
  UIColor *borderColor = [_config codeBlockBorderColor];
  UIColor *backgroundColor = [_config codeBlockBackgroundColor] ?: [UIColor clearColor];
  // The radius is that of the middle of the border.
  self.layer.cornerRadius = radius > 0 ? radius + borderWidth / 2 : 0;
  self.layer.borderWidth = borderColor ? borderWidth : 0;
  self.layer.borderColor = borderColor.CGColor;
  if (![backgroundColor isEqual:self.backgroundColor]) {
    self.backgroundColor = backgroundColor;
    [_headerView setNeedsDisplay];
  }
}

- (void)setupBox
{
  [self styleBox];
  _headerView = [[ENRMCodeBlockHeaderView alloc] initWithFrame:CGRectZero];
  _headerView.backgroundColor = [UIColor clearColor];
  _headerView.contentMode = UIViewContentModeRedraw;
  _headerView.userInteractionEnabled = NO;
  [self addSubview:_headerView];
}
#endif

- (void)setupScrollView
{
  _scrollView = [[ENRMHorizontalScrollView alloc] init];
  _scrollView.showsVerticalScrollIndicator = NO;
  _scrollView.showsHorizontalScrollIndicator = YES;
  _codeContentView = [[ENRMCodeBlockContentView alloc] initWithFrame:CGRectZero];
  BOOL darkBackground = ENRMColorIsDark([_config codeBlockBackgroundColor]);
#if !TARGET_OS_OSX
  _scrollView.alwaysBounceHorizontal = NO;
  _scrollView.backgroundColor = [UIColor clearColor];
  _scrollView.isAccessibilityElement = NO;
  _scrollView.accessibilityElementsHidden = YES;
  _scrollView.indicatorStyle = darkBackground ? UIScrollViewIndicatorStyleWhite : UIScrollViewIndicatorStyleDefault;
  _codeContentView.backgroundColor = [UIColor clearColor];
  [_scrollView addSubview:_codeContentView];
  [_codeContentView addInteraction:[[UIContextMenuInteraction alloc] initWithDelegate:self]];
#else
  ((NSScrollView *)_scrollView).drawsBackground = NO;
  ((NSScrollView *)_scrollView).scrollerKnobStyle =
      darkBackground ? NSScrollerKnobStyleLight : NSScrollerKnobStyleDefault;
  __weak ENRMCodeBlockContainerView *weakSelf = self;
  NSMenu * (^menuProvider)(void) = ^{ return [weakSelf buildContextMenu]; };
  _codeContentView.menuProvider = menuProvider;
  [(NSScrollView *)_scrollView setDocumentView:_codeContentView];
#endif
  [self addSubview:_scrollView];
}

- (void)layoutScrollArea
{
  CGFloat borderW = ceil([_config codeBlockBorderWidth]);
  CGFloat headerH = [self headerHeight];
  CGFloat inset = [self contentInset];
  CGRect frame = CGRectMake(borderW, headerH, MAX(self.bounds.size.width - borderW * 2, 0),
                            MAX(self.bounds.size.height - headerH - borderW, 0));
  _scrollView.frame = frame;

  CGFloat horizontalPad = MAX(inset - borderW, 0);
  CGFloat contentWidth = MAX(_codeSize.width + horizontalPad * 2, frame.size.width);
  _codeContentView.frame = CGRectMake(0, 0, contentWidth, frame.size.height);
  [_codeContentView layoutPartsFromOrigin:CGPointMake(horizontalPad, inset)];
#if !TARGET_OS_OSX
  _scrollView.contentSize = CGSizeMake(contentWidth, frame.size.height);
  _scrollView.scrollEnabled = contentWidth > frame.size.width;
#endif
}

// The code pane starts after the content inset and one header-label line.
- (CGFloat)headerHeight
{
  return [self contentInset] + _headerLabelLineHeight;
}

- (CGFloat)headerCenterY
{
  // The divider sits halfway into the code pane's top inset.
  return ([self headerHeight] + [self contentInset] / 2) / 2;
}

- (void)layoutHeaderButton
{
  [ENRMCodeBlockContainerView layoutHeaderCopyButton:_copyButton width:self.bounds.size.width config:_config];
}

#if !TARGET_OS_OSX
- (void)layoutSubviews
{
  [super layoutSubviews];
  _headerView.frame = CGRectMake(0, 0, self.bounds.size.width, ceil([self headerHeight] + [self contentInset]));
  [self layoutHeaderButton];
  [self layoutScrollArea];
}
#else
- (void)layout
{
  [super layout];
  [self layoutHeaderButton];
  [self layoutScrollArea];
}
#endif

#if TARGET_OS_OSX
- (BOOL)isFlipped
{
  return YES;
}

- (void)setFrameSize:(NSSize)newSize
{
  [super setFrameSize:newSize];
  [self setNeedsDisplay:YES];
}
#endif

// Highlighting is deferred while pending, applied once the block closes.
- (void)rebuildAttributedCode
{
  NSAttributedString *plainCode = [self plainAttributedCode];
  NSAttributedString *highlighted =
      _pending ? nil : ENRMHighlightedAttributedCode(plainCode, _cachedCode, _cachedLanguage, _config);
  _attributedCode = highlighted ?: plainCode;
  // Setting attributedCode builds and lays out the TextKit stack of each changed part once;
  // width then reads out of that layout, and height stays analytic.
  _codeContentView.attributedCode = _attributedCode;
  _codeSize = CGSizeMake(_codeContentView.usedWidth, ENRMCodeBlockCodeHeight(_cachedCode, _config));
}

- (void)applyCodeBlockNode:(MarkdownASTNode *)node
{
  _cachedCode = ENRMCodeBlockExtractCode(node);
  _fenceChar = ENRMCodeBlockFenceChar(node);

  NSString *newLanguage = ENRMCodeBlockLanguage(node);
  BOOL languageChanged = newLanguage != _cachedLanguage && ![newLanguage isEqualToString:_cachedLanguage];
  if (languageChanged) {
    _cachedLanguage = newLanguage;
    _displayLanguage = ENRMCodeBlockDisplayLanguageName(newLanguage);
    [self rebuildLanguageLabel];
#if !TARGET_OS_OSX
    [_headerView setNeedsDisplay];
#endif
  }

  [self rebuildAttributedCode];

  // iOS VoiceOver reads the copy label live via accessibilityCustomActions and the
  // button is hidden behind the container's single a11y element, so its own label
  // is consumed only on macOS; refresh it there on each content update.
#if TARGET_OS_OSX
  _copyButton.accessibilityLabel = self.dynamicProps.menuCopyLabel;
#endif

#if !TARGET_OS_OSX
  [self styleBox];
  [self setNeedsLayout];
#else
  self.needsLayout = YES;
  [self setNeedsDisplay:YES];
#endif
}

- (void)rebuildLanguageLabel
{
  if (_displayLanguage.length == 0) {
    _languageLabel = nil;
    _languageLabelSize = CGSizeZero;
    return;
  }
  NSMutableDictionary *labelAttributes = [NSMutableDictionary dictionary];
  labelAttributes[NSFontAttributeName] = _headerFont;
  RCTUIColor *labelColor = [[_config codeBlockColor] colorWithAlphaComponent:kENRMHeaderSecondaryAlpha];
  if (labelColor) {
    labelAttributes[NSForegroundColorAttributeName] = labelColor;
  }
  _languageLabel = [[NSAttributedString alloc] initWithString:_displayLanguage attributes:labelAttributes];
  _languageLabelSize = _languageLabel.size;
}

- (NSAttributedString *)plainAttributedCode
{
  return ENRMCodeBlockPlainAttributedCode(_cachedCode, _config);
}

- (CGFloat)contentInset
{
  return ENRMCodeBlockContentInset(_config);
}

- (CGFloat)measureHeight:(CGFloat)maxWidth
{
  CGFloat inset = [self contentInset];
  return _codeSize.height + inset * 2 + [self headerHeight];
}

+ (CGFloat)measureHeightForCodeBlockNode:(MarkdownASTNode *)node config:(StyleConfig *)config
{
  CGFloat inset = ENRMCodeBlockContentInset(config);
  CGFloat headerH = inset + ENRMCodeBlockHeaderLabelLineHeight(ENRMCodeBlockHeaderFont(config));
  CGFloat codeHeight = ENRMCodeBlockCodeHeight(ENRMCodeBlockExtractCode(node), config);
  return codeHeight + inset * 2 + headerH;
}

#if TARGET_OS_OSX
- (void)drawRect:(CGRect)rect
{
  CGFloat borderWidth = [_config codeBlockBorderWidth];
  CGFloat radius = [_config codeBlockBorderRadius];
  CGRect borderRect = CGRectInset(self.bounds, borderWidth / 2, borderWidth / 2);
  NSBezierPath *path = [NSBezierPath bezierPathWithRoundedRect:borderRect xRadius:radius yRadius:radius];

  RCTUIColor *backgroundColor = [_config codeBlockBackgroundColor];
  if (backgroundColor) {
    [backgroundColor setFill];
    [path fill];
  }
  if (borderWidth > 0) {
    RCTUIColor *borderColor = [_config codeBlockBorderColor];
    if (borderColor) {
      path.lineWidth = borderWidth;
      [borderColor setStroke];
      [path stroke];
    }
  }

  [self drawHeader];
}
#endif

- (void)drawHeader
{
  CGFloat borderWidth = [_config codeBlockBorderWidth];
  CGFloat inset = [self contentInset];
  CGFloat headerH = [self headerHeight];

  // Divider between the header and the code, centered in the gap the code
  // text's top inset creates, so it adds no height of its own.
  RCTUIColor *dividerColor = [[_config codeBlockColor] colorWithAlphaComponent:kENRMHeaderDividerAlpha];
  if (dividerColor) {
    CGRect dividerRect = CGRectMake(borderWidth, headerH + inset / 2, self.bounds.size.width - borderWidth * 2, 1);
    [dividerColor setFill];
#if !TARGET_OS_OSX
    [[UIBezierPath bezierPathWithRect:dividerRect] fill];
#else
    [[NSBezierPath bezierPathWithRect:dividerRect] fill];
#endif
  }

  if (_languageLabel.length > 0) {
    [_languageLabel drawAtPoint:CGPointMake(inset, [self headerCenterY] - _languageLabelSize.height / 2)];
  }
}

- (NSString *)fencedMarkdown
{
  return ENRMCodeBlockFencedMarkdown(_cachedCode, _cachedLanguage, _fenceChar);
}

- (void)copyCodeToPasteboard
{
  copyStringToPasteboard(_cachedCode);
  if (self.onCopyPress) {
    self.onCopyPress(_cachedCode ?: @"", _cachedLanguage ?: @"");
  }
}

- (void)copyMarkdownToPasteboard
{
  copyStringToPasteboard([self fencedMarkdown]);
}

#if !TARGET_OS_OSX
- (void)handleCodeBlockTap:(UITapGestureRecognizer *)recognizer
{
  if (!self.dynamicProps.enableCodeBlockPress || _pending) {
    return;
  }
  if (self.onCodeBlockPress) {
    self.onCodeBlockPress(_cachedCode ?: @"", _cachedLanguage ?: @"");
  }
}

- (BOOL)gestureRecognizerShouldBegin:(UIGestureRecognizer *)gestureRecognizer
{
  if (gestureRecognizer == _tapRecognizer) {
    return self.dynamicProps.enableCodeBlockPress && !_pending;
  }
  return YES;
}

- (BOOL)gestureRecognizer:(UIGestureRecognizer *)gestureRecognizer shouldReceiveTouch:(UITouch *)touch
{
  // Let the copy button handle its own tap.
  for (UIView *hit = touch.view; hit != nil; hit = hit.superview) {
    if (hit == _copyButton) {
      return NO;
    }
  }
  return YES;
}
#endif

#if !TARGET_OS_OSX
- (UIContextMenuConfiguration *)contextMenuInteraction:(UIContextMenuInteraction *)interaction
                        configurationForMenuAtLocation:(CGPoint)location
{
  if (!self.dynamicProps.enableBlockContextMenu || _pending) {
    return nil;
  }
  return [UIContextMenuConfiguration
      configurationWithIdentifier:nil
                  previewProvider:nil
                   actionProvider:^UIMenu *(NSArray<UIMenuElement *> *suggestedActions) {
                     UIAction *copyCode =
                         [UIAction actionWithTitle:self.dynamicProps.menuCopyLabel
                                             image:[RCTUIImage systemImageNamed:@"doc.on.doc"]
                                        identifier:nil
                                           handler:^(__kindof UIAction *action) { [self copyCodeToPasteboard]; }];

                     UIAction *copyMarkdown =
                         [UIAction actionWithTitle:self.dynamicProps.menuCopyAsMarkdownLabel
                                             image:[RCTUIImage systemImageNamed:@"doc.text"]
                                        identifier:nil
                                           handler:^(__kindof UIAction *action) { [self copyMarkdownToPasteboard]; }];

                     return [UIMenu menuWithTitle:@"" children:@[ copyCode, copyMarkdown ]];
                   }];
}
#endif

#if TARGET_OS_OSX
- (NSMenu *)buildContextMenu
{
  if (!self.dynamicProps.enableBlockContextMenu || _pending) {
    return nil;
  }
  NSMenu *menu = [[NSMenu alloc] initWithTitle:@""];
  [menu addItem:ENRMCreateMenuItem(self.dynamicProps.menuCopyLabel, ^{ [self copyCodeToPasteboard]; })];
  [menu addItem:ENRMCreateMenuItem(self.dynamicProps.menuCopyAsMarkdownLabel, ^{ [self copyMarkdownToPasteboard]; })];
  return menu;
}

- (NSMenu *)menuForEvent:(NSEvent *)event
{
  return [self buildContextMenu];
}
#endif

- (NSString *)accessibilityLabel
{
  return _cachedCode;
}

#if !TARGET_OS_OSX
- (UIAccessibilityTraits)accessibilityTraits
{
  return UIAccessibilityTraitStaticText;
}

// The container is a single accessibility element, which hides the copy
// button subview from VoiceOver; expose the copy action explicitly instead.
- (NSArray<UIAccessibilityCustomAction *> *)accessibilityCustomActions
{
  if (_pending || self.dynamicProps.menuCopyLabel.length == 0) {
    return @[];
  }
  UIAccessibilityCustomAction *copyAction =
      [[UIAccessibilityCustomAction alloc] initWithName:self.dynamicProps.menuCopyLabel
                                                 target:self
                                               selector:@selector(performCopyAccessibilityAction:)];
  return @[ copyAction ];
}

- (BOOL)performCopyAccessibilityAction:(UIAccessibilityCustomAction *)action
{
  [self copyCodeToPasteboard];
  return YES;
}
#endif

@end
