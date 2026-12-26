// Lab only, never shipped. Types letters into the box that has the keyboard, and times each from the moment it is
// sent to the end of the main thread's turn that handed the picture with it to iOS.
// /tmp/lab-type (letters, then the ms between them) starts it, /tmp/lab-typed.json is the answer.
#import "ENRMCodeBlockContainerView.h"
#import "MarkdownASTNode.h"
#import "StyleConfig.h"
#import <QuartzCore/QuartzCore.h>
#import <UIKit/UIKit.h>
#import <UserNotifications/UserNotifications.h>
#import <mach/mach.h>
#import <objc/runtime.h>
#include <vector>

static __weak UIResponder *gFirst;

@interface UIResponder (ENRMLab)
- (void)enrmLabTakeFirst:(id)sender;
@end
@implementation UIResponder (ENRMLab)
- (void)enrmLabTakeFirst:(id)sender
{
  gFirst = self;
}
@end

@interface ENRMLab : NSObject
@end

@implementation ENRMLab {
  std::vector<double> _pending;
  std::vector<double> _letters;
  std::vector<double> _turns;
  double _turnStart;
  BOOL _on;
}

static double nowMs(void)
{
  return CACurrentMediaTime() * 1000;
}

/// Processor time of the main thread, in ms.
static double mainCpu(thread_t thread)
{
  thread_basic_info_data_t info;
  mach_msg_type_number_t count = THREAD_BASIC_INFO_COUNT;
  if (thread_info(thread, THREAD_BASIC_INFO, (thread_info_t)&info, &count) != KERN_SUCCESS)
    return -1;
  return (info.user_time.seconds + info.system_time.seconds) * 1000.0 +
         (info.user_time.microseconds + info.system_time.microseconds) / 1000.0;
}

+ (void)load
{
  // No question about notifications over the chat.
  Method ask = class_getInstanceMethod(UNUserNotificationCenter.class,
                                       @selector(requestAuthorizationWithOptions:completionHandler:));
  method_setImplementation(
      ask, imp_implementationWithBlock(^(id center, NSUInteger options, void (^done)(BOOL, NSError *)) {
        if (done)
          done(NO, nil);
      }));
  static ENRMLab *lab;
  lab = [ENRMLab new];
  [lab performSelectorOnMainThread:@selector(start) withObject:nil waitUntilDone:NO];
}

- (void)start
{
  // After Core Animation's own observer (order 2000000), which hands the picture over.
  CFRunLoopObserverRef end = CFRunLoopObserverCreateWithHandler(
      NULL, kCFRunLoopBeforeWaiting | kCFRunLoopExit, true, INT_MAX,
      ^(CFRunLoopObserverRef o, CFRunLoopActivity a) { [self turnEnded]; });
  CFRunLoopObserverRef begin =
      CFRunLoopObserverCreateWithHandler(NULL, kCFRunLoopAfterWaiting, true, INT_MIN,
                                         ^(CFRunLoopObserverRef o, CFRunLoopActivity a) { self->_turnStart = nowMs(); });
  CFRunLoopAddObserver(CFRunLoopGetMain(), end, kCFRunLoopCommonModes);
  CFRunLoopAddObserver(CFRunLoopGetMain(), begin, kCFRunLoopCommonModes);
  thread_t main = mach_thread_self();
  [NSThread detachNewThreadWithBlock:^{
    while (true) {
      [NSThread sleepForTimeInterval:0.1];
      if ([NSFileManager.defaultManager removeItemAtPath:@"/tmp/lab-blocks" error:nil])
        dispatch_sync(dispatch_get_main_queue(), ^{ [self drawBlocks]; });
      NSString *order = [NSString stringWithContentsOfFile:@"/tmp/lab-type" encoding:NSUTF8StringEncoding error:nil];
      if (!order.length)
        continue;
      [NSFileManager.defaultManager removeItemAtPath:@"/tmp/lab-type" error:nil];
      [self type:[order componentsSeparatedByString:@" "] main:main];
    }
  }];
}

static UIView *findBlock(UIView *view)
{
  if ([view isKindOfClass:ENRMCodeBlockContainerView.class])
    return view;
  for (UIView *child in view.subviews)
    if (UIView *found = findBlock(child))
      return found;
  return nil;
}

/// Pictures of one long block: grown piece by piece and closed, still open, and given at once.
- (void)drawBlocks
{
  UIWindow *window = nil;
  ENRMCodeBlockContainerView *shown = nil;
  for (UIScene *scene in UIApplication.sharedApplication.connectedScenes)
    if ([scene isKindOfClass:UIWindowScene.class])
      for (UIWindow *each in ((UIWindowScene *)scene).windows)
        if (!shown && (shown = (ENRMCodeBlockContainerView *)findBlock(each)))
          window = each;
  NSMutableArray<NSString *> *lines = [NSMutableArray new];
  for (int i = 1; i <= 460; i++) {
    NSString *line = [NSString stringWithFormat:@"  const value%d = compute(\"gjpqy %d\", { deep: [%d, null] });", i, i, i];
    if (i % 40 == 0 || i % 40 == 1 || i % 17 == 0)
      line = @"";
    else if (i % 13 == 0)
      line = [NSString stringWithFormat:@"// Tiếng Việt ỆỖ 😀 中文 %d", i];
    else if (i % 29 == 0)
      line = [line stringByAppendingString:line];
    [lines addObject:line];
  }
  NSArray *names = @[ @"grown", @"open", @"once", @"dark" ];
  UIColor *lightBox = nil, *lightText = nil;
  for (NSString *name in names) {
    if (!shown)
      break;
    ENRMCodeBlockContainerView *block = [[ENRMCodeBlockContainerView alloc] initWithConfig:shown.config];
    block.pending = ![name isEqual:@"once"];
    [window insertSubview:block atIndex:0];
    for (NSUInteger count = [name isEqual:@"once"] ? lines.count : 1; count <= lines.count; count += count == lines.count ? 1 : MIN(9, lines.count - count)) {
      // The app goes dark while the block grows.
      if ([name isEqual:@"dark"] && count > 200 && lightBox == nil) {
        lightBox = shown.config.codeBlockBackgroundColor;
        lightText = shown.config.codeBlockColor;
        shown.config.codeBlockBackgroundColor = UIColor.blackColor;
        shown.config.codeBlockColor = UIColor.whiteColor;
      }
      MarkdownASTNode *node = [[MarkdownASTNode alloc] initWithType:MarkdownNodeTypeCodeBlock];
      [node setAttribute:@"language" value:@"typescript"];
      MarkdownASTNode *text = [[MarkdownASTNode alloc] initWithType:MarkdownNodeTypeText];
      text.content = [[lines subarrayWithRange:NSMakeRange(0, count)] componentsJoinedByString:@"\n"];
      [node addChild:text];
      [block applyCodeBlockNode:node];
      block.frame = CGRectMake(0, 0, 350, [block measureHeight:350]);
      [block layoutIfNeeded];
      [CATransaction flush];
    }
    if ([name isEqual:@"grown"]) {
      block.pending = NO;
      [block layoutIfNeeded];
    }
    // Piece by piece, in front of everything: iOS gives no picture of what is higher than the screen.
    UIView *frame = [[UIView alloc] initWithFrame:CGRectMake(0, 60, 350, 600)];
    frame.clipsToBounds = YES;
    frame.backgroundColor = UIColor.whiteColor;
    [window addSubview:frame];
    [frame addSubview:block];
    CGFloat height = block.bounds.size.height;
    for (int piece = 0; piece * 600 < height; piece++) {
      block.frame = CGRectMake(0, -600 * piece, 350, height);
      UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:frame.bounds.size];
      NSData *png = [renderer PNGDataWithActions:^(UIGraphicsImageRendererContext *context) {
        BOOL drew = [frame drawViewHierarchyInRect:frame.bounds afterScreenUpdates:YES];
        if (!drew)
          NSLog(@"LAB no picture of %@ %d", name, piece);
      }];
      [png writeToFile:[NSString stringWithFormat:@"/tmp/lab-block-%@-%d.png", name, piece] atomically:YES];
    }
    [frame removeFromSuperview];
  }
  if (lightBox) {
    shown.config.codeBlockBackgroundColor = lightBox;
    shown.config.codeBlockColor = lightText;
  }
  [(shown ? @"ok" : @"no block on screen") writeToFile:@"/tmp/lab-blocks-done"
                                           atomically:YES
                                             encoding:NSUTF8StringEncoding
                                                error:nil];
}

- (void)turnEnded
{
  if (!_on)
    return;
  double now = nowMs();
  if (_turnStart)
    _turns.push_back(now - _turnStart);
  _turnStart = 0;
  for (double sent : _pending)
    _letters.push_back(now - sent);
  _pending.clear();
}

- (void)type:(NSArray<NSString *> *)order main:(thread_t)main
{
  NSString *letters = order[0];
  double pause = order[1].doubleValue;
  __block NSString *box = nil;
  dispatch_sync(dispatch_get_main_queue(), ^{
    gFirst = nil;
    [UIApplication.sharedApplication sendAction:@selector(enrmLabTakeFirst:) to:nil from:nil forEvent:nil];
    box = NSStringFromClass(gFirst.class);
    // What an earlier part left.
    if ([gFirst conformsToProtocol:@protocol(UIKeyInput)])
      for (int i = 0; i < 300 && [(id<UIKeyInput>)gFirst hasText]; i++)
        [(id<UIKeyInput>)gFirst deleteBackward];
  });
  [NSThread sleepForTimeInterval:1];
  dispatch_sync(dispatch_get_main_queue(), ^{
    self->_letters.clear();
    self->_turns.clear();
    self->_on = YES;
  });
  double cpu = mainCpu(main);
  double start = nowMs();
  for (NSUInteger i = 0; i < letters.length; i++) {
    NSString *letter = [letters substringWithRange:NSMakeRange(i, 1)];
    double sent = nowMs();
    dispatch_async(dispatch_get_main_queue(), ^{
      if ([gFirst conformsToProtocol:@protocol(UIKeyInput)])
        [(id<UIKeyInput>)gFirst insertText:letter];
      self->_pending.push_back(sent);
    });
    [NSThread sleepForTimeInterval:(pause + arc4random_uniform(60)) / 1000];
  }
  double took = nowMs() - start;
  cpu = mainCpu(main) - cpu;
  __block NSDictionary *answer;
  dispatch_sync(dispatch_get_main_queue(), ^{
    self->_on = NO;
    NSMutableArray *shown = [NSMutableArray new], *turns = [NSMutableArray new];
    for (double ms : self->_letters)
      [shown addObject:@(round(ms * 10) / 10)];
    for (double ms : self->_turns)
      [turns addObject:@(round(ms * 10) / 10)];
    NSString *text = [gFirst isKindOfClass:UITextView.class]    ? ((UITextView *)gFirst).text
                     : [gFirst isKindOfClass:UITextField.class] ? ((UITextField *)gFirst).text
                                                                : @"";
    answer = @{
      @"box" : box ?: @"none",
      @"text" : text ?: @"",
      @"letters" : shown,
      @"turns" : turns,
      @"took" : @(took),
      @"cpu" : @(cpu)
    };
  });
  [[NSJSONSerialization dataWithJSONObject:answer options:0 error:nil] writeToFile:@"/tmp/lab-typed.json"
                                                                        atomically:YES];
  // An empty box for the next part.
  [NSThread sleepForTimeInterval:1];
  dispatch_sync(dispatch_get_main_queue(), ^{
    if ([gFirst conformsToProtocol:@protocol(UIKeyInput)])
      for (NSUInteger i = 0; i < letters.length; i++)
        [(id<UIKeyInput>)gFirst deleteBackward];
    [gFirst resignFirstResponder];
  });
}

@end
