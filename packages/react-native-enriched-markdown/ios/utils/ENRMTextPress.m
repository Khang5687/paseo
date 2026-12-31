#import "ENRMTextPress.h"
#import "ENRMTextHitTest.h"

// UIKit takes two taps this close together for a double tap.
static const NSTimeInterval kENRMDoubleTapInterval = 0.35;

NSString *ENRMTextThroughLine(NSString *text, NSUInteger index)
{
  if (index >= text.length)
    return text;
  // newlineCharacterSet also holds U+2028, which stands for a line break inside a paragraph.
  NSRange lineBreak = [text rangeOfCharacterFromSet:NSCharacterSet.newlineCharacterSet
                                            options:0
                                              range:NSMakeRange(index, text.length - index)];
  return lineBreak.location == NSNotFound ? text : [text substringToIndex:lineBreak.location];
}

@implementation ENRMTextPress {
  NSUInteger _tapCount;
}

- (void)tapOnTextView:(ENRMPlatformTextView *)textView
           recognizer:(ENRMTapRecognizer *)recognizer
         hadSelection:(BOOL)hadSelection
                 emit:(void (^)(ENRMPlatformTextView *textView, NSUInteger index))emit
{
  NSUInteger tap = ++_tapCount;
  NSUInteger index = ENRMCharacterIndexForTap(textView, recognizer);
  if (hadSelection || index == NSNotFound)
    return;

  __weak ENRMTextPress *weakSelf = self;
  __weak ENRMPlatformTextView *weakTextView = textView;
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kENRMDoubleTapInterval * NSEC_PER_SEC)),
                 dispatch_get_main_queue(), ^{
                   ENRMTextPress *strongSelf = weakSelf;
                   ENRMPlatformTextView *strongTextView = weakTextView;
                   if (!strongSelf || !strongTextView || strongSelf->_tapCount != tap)
                     return;
                   if (strongTextView.selectedRange.length > 0)
                     return;
                   emit(strongTextView, index);
                 });
}

- (void)cancel
{
  _tapCount++;
}

@end
