#pragma once

#import "ENRMUIKit.h"

NS_ASSUME_NONNULL_BEGIN

#ifdef __cplusplus
extern "C" {
#endif

/// The text up to the end of the line that holds `index`. A line ends at a line break, not where it wraps.
NSString *ENRMTextThroughLine(NSString *text, NSUInteger index);

#ifdef __cplusplus
}
#endif

/// Reports a tap on plain text. The second tap of a double tap selects a word, so the press waits
/// until none can come.
@interface ENRMTextPress : NSObject

/// `hadSelection`: text was selected when the tap landed, so the tap only clears it.
- (void)tapOnTextView:(ENRMPlatformTextView *)textView
           recognizer:(ENRMTapRecognizer *)recognizer
         hadSelection:(BOOL)hadSelection
                 emit:(void (^)(ENRMPlatformTextView *textView, NSUInteger index))emit;

/// Drops a press that still waits.
- (void)cancel;

@end

NS_ASSUME_NONNULL_END
