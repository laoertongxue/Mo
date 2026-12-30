#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

// 搜狗 6.25 高速选词时，最后一个字母的候选可能尚未更新。此时空格会把
// zhong'wen 变成「中文n」，再打 ceshi 会直接收到「中文你测试」。
// 不能事后删字。等 WebKit 确认字母已进入组字，再留一小段候选更新时间。
// 只补足最后一个组字回执和选词之间的间隔。实测仅延长等待会让下一个
// 词的一串按键在同一轮循环涌入输入法，故积压字母也要分开派发。
static const NSTimeInterval candidateInterval = 0.060;
static const NSTimeInterval lastLetterInterval = 0.045;
static const NSTimeInterval replayInterval = 0.014;
static const NSTimeInterval replyTimeout = 0.400;
static const NSUInteger queueLimit = 64;

static NSTimeInterval clockNow(void) {
    return NSProcessInfo.processInfo.systemUptime;
}

typedef NS_ENUM(NSInteger, MoKey) { MoOther, MoLetter, MoCandidate };

static MoKey classify(NSEvent *event) {
    NSEventModifierFlags shortcuts = NSEventModifierFlagShift | NSEventModifierFlagControl |
        NSEventModifierFlagCommand | NSEventModifierFlagOption;
    if (event.type != NSEventTypeKeyDown || event.isARepeat || (event.modifierFlags & shortcuts))
        return MoOther;
    NSString *s = event.charactersIgnoringModifiers;
    if (s.length != 1) return MoOther;
    unichar c = [s characterAtIndex:0];
    if (c >= 'a' && c <= 'z') return MoLetter;
    if (c == ' ' || (c >= '1' && c <= '9')) return MoCandidate;
    return MoOther;
}

// 每个 WKWebView 独立持有。只在正文/源码框有焦点时接收本应用的事件。
@interface MoCandidateGate : NSObject <WKScriptMessageHandler>
@property(nonatomic, weak) WKWebView *view;
@property(nonatomic, strong) id monitor;
// 只平衡本视图自己暂停的注册。不能移除设置、查找和标题输入框的已有历史。
@property(nonatomic, weak) NSUndoManager *documentUndoManager;
@property(nonatomic, strong) NSMutableArray<NSEvent *> *pending;
@property(nonatomic) NSUInteger outstanding;
@property(nonatomic) BOOL afterLetter;
@property(nonatomic) NSTimeInterval readyAt, deadline, nextLetterAt;
@end

@implementation MoCandidateGate
// 正文代理和源码框的撤销由 Rust 按标签管理。WebKit 再注册一份会让
// EditCommandComposition 一直持有切走的文字节点，甚至跨过文稿关闭。
- (void)useDocumentHistory:(NSUndoManager *)manager {
    NSUndoManager *previous = _documentUndoManager;
    if (previous == manager) return;
    _documentUndoManager = nil;
    if (previous && !previous.isUndoRegistrationEnabled) [previous enableUndoRegistration];
    if (manager.isUndoRegistrationEnabled && !manager.isUndoing && !manager.isRedoing) {
        [manager disableUndoRegistration];
        _documentUndoManager = manager;
    }
}

- (BOOL)inEditor {
    NSWindow *window = _view.window;
    return window.isKeyWindow && window.firstResponder == _view &&
        [NSTextInputContext.currentInputContext.selectedKeyboardInputSource
            isEqualToString:@"com.sogou.inputmethod.sogou.pinyin"];
}

- (void)reset {
    _readyAt = _deadline = _nextLetterAt = 0;
    _outstanding = 0;
    _afterLetter = NO;
    [_pending removeAllObjects];
}

- (void)sent:(MoKey)key {
    _afterLetter = key == MoLetter;
    if (_afterLetter) ++_outstanding;
}

- (void)acknowledgeMarked:(BOOL)marked {
    if (!_outstanding) return;
    --_outstanding;
    _readyAt = marked ? clockNow() + candidateInterval : 0;
    if (!marked && !_outstanding) _nextLetterAt = 0;
    if (!_outstanding && _pending.count && classify(_pending.firstObject) == MoCandidate)
        [self drain:NO];
}

- (void)wakeAfter:(NSTimeInterval)delay {
    __weak MoCandidateGate *gate = self;
    __weak NSEvent *first = _pending.firstObject;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)),
                   dispatch_get_main_queue(), ^{
        if (first && gate.pending.firstObject == first) [gate drain:NO];
    });
}

// 上一个候选仍为「zhong'we」时紧跟 n，即使再等 100 ms 才选词，
// 也可能留下 n。末键前也需要间隔。已知后面还有字母才适当追赶。
- (BOOL)anotherLetterFollows {
    for (NSUInteger i = 1; i < _pending.count; i++) {
        NSEvent *next = _pending[i];
        if (next.type == NSEventTypeKeyDown) return classify(next) == MoLetter;
    }
    return NO;
}

// 组字结束通知可能属于上个词，不可据此清空下一词。只有原控件还能接收
// 输入时才按序送回原事件。定时回调只认原队首，不能重放或提前唤醒后续队列。
- (void)drain:(BOOL)force {
    if (![self inEditor]) {
        [self reset];
        return;
    }
    while (_pending.count) {
        NSEvent *event = _pending.firstObject;
        MoKey key = classify(event);
        if (!force && key == MoLetter) {
            NSTimeInterval remaining = _nextLetterAt - clockNow();
            if ([self anotherLetterFollows]) remaining -= lastLetterInterval - replayInterval;
            if (remaining > 0) {
                [self wakeAfter:remaining];
                return;
            }
        }
        if (!force && _afterLetter && key == MoCandidate) {
            NSTimeInterval now = clockNow();
            if (!_deadline) _deadline = now + replyTimeout;
            NSTimeInterval delay = (_outstanding ? _deadline : MIN(_deadline, _readyAt)) - now;
            if (delay > 0) {
                [self wakeAfter:delay];
                return;
            }
            _outstanding = 0;
            _deadline = 0;
        }
        [_pending removeObjectAtIndex:0];
        if (event.type == NSEventTypeKeyDown) {
            [self sent:key];
            // 字母之间才需要分隔。选词已经结束后不再给下一词的首字母叠加等待。
            _nextLetterAt = !force && key == MoLetter ? clockNow() + lastLetterInterval : 0;
        }
        [_view.window sendEvent:event];
    }
    _deadline = 0;
}

- (NSEvent *)handle:(NSEvent *)event {
    MoKey key = classify(event);
    BOOL local = event.window == _view.window;
    BOOL up = event.type == NSEventTypeKeyUp;
    if (_pending.count) {
        if (local && _pending.count < queueLimit && (up || key != MoOther)) {
            [_pending addObject:event];
            if (key == MoLetter && classify(_pending.firstObject) == MoLetter) [self drain:NO];
            return nil;
        }
        // 点击、快捷键、退格、Esc 等不能越过已经按下的选词键。
        [self drain:YES];
    }
    if (up) return event;
    BOOL earlySelection = _afterLetter && key == MoCandidate && (_outstanding || clockNow() < _readyAt);
    BOOL catchingUp = key == MoLetter && clockNow() < _nextLetterAt;
    if (local && (earlySelection || catchingUp) && [self inEditor]) {
        [_pending addObject:event];
        [self drain:NO];
        return nil;
    }
    // 系统也可能在主线程忙完后一次送来多个字母，即使本地队列刚好为空。
    // 记录直达字母的时间，避免队尾和下一次直达之间重新出现零间隔。
    [self sent:local ? key : MoOther];
    _nextLetterAt = _afterLetter ? clockNow() + lastLetterInterval : 0;
    return event;
}

- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
    if (!message.frameInfo.isMainFrame || message.webView != _view ||
        ![message.body isKindOfClass:NSString.class]) return;
    NSString *signal = message.body;
    if ([signal isEqualToString:@"focus"]) {
        [self useDocumentHistory:_view.undoManager];
        if (_monitor) return;
        __weak MoCandidateGate *gate = self;
        NSEventMask mask = NSEventMaskKeyDown | NSEventMaskKeyUp | NSEventMaskLeftMouseDown |
            NSEventMaskRightMouseDown | NSEventMaskOtherMouseDown | NSEventMaskFlagsChanged;
        _monitor = [NSEvent addLocalMonitorForEventsMatchingMask:mask handler:^NSEvent *(NSEvent *e) {
            MoCandidateGate *target = gate;
            return target ? [target handle:e] : e;
        }];
    } else if ([signal isEqualToString:@"blur"]) {
        [self useDocumentHistory:nil];
        if (_monitor) [NSEvent removeMonitor:_monitor];
        _monitor = nil;
        [self reset];
    } else if (_monitor && ([signal isEqualToString:@"marked"] || [signal isEqualToString:@"plain"])) {
        [self acknowledgeMarked:[signal isEqualToString:@"marked"]];
    }
}

- (void)dealloc {
    NSUndoManager *manager = _documentUndoManager;
    if (manager && !manager.isUndoRegistrationEnabled) [manager enableUndoRegistration];
    if (_monitor) [NSEvent removeMonitor:_monitor];
}
@end

void mo_sogou(WKWebView *view) {
    MoCandidateGate *gate = MoCandidateGate.new;
    gate.view = view;
    gate.pending = NSMutableArray.new;
    [view.configuration.userContentController addScriptMessageHandler:gate name:@"moInput"];
}
