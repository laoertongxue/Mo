// 用测试替身驱动真实的候选队列和主线程定时器。不切换输入源，不向系统发按键。
#import "../src/sogou.m"
#include <assert.h>

@interface TestWindow : NSObject
@property(strong) NSMutableArray *delivered;
@property(strong) NSMutableArray<NSNumber *> *times;
@end
@implementation TestWindow
- (id)window { return self; }
- (void)sendEvent:(id)event {
    [_delivered addObject:event];
    [_times addObject:@(clockNow())];
}
@end

@interface TestKey : NSObject
@property(weak) TestWindow *window;
@property(copy) NSString *charactersIgnoringModifiers;
@property NSEventType type;
@property NSEventModifierFlags modifierFlags;
@property BOOL isARepeat;
@end
@implementation TestKey
@end

@interface TestGate : MoCandidateGate
@property BOOL eligible;
@end
@implementation TestGate
- (BOOL)inEditor { return _eligible; }
@end

static NSEvent *key(TestWindow *window, NSString *s, NSEventType type) {
    TestKey *event = TestKey.new;
    event.window = window;
    event.charactersIgnoringModifiers = s;
    event.type = type;
    return (id)event;
}

static void waitForTimers(double seconds) {
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]];
}

// 在真实 NSUndoManager 上验证焦点边界，不创建 NSApplication 或窗口。
static void testDocumentHistory(void) {
    NSUndoManager *manager = NSUndoManager.new;
    NSUndoManager *other = NSUndoManager.new;
    manager.groupsByEvent = NO;
    NSObject *owner = NSObject.new;
    __block int calls = 0;
    [manager beginUndoGrouping];
    [manager registerUndoWithTarget:owner handler:^(NSObject *obj) { calls += 1; }];
    [manager endUndoGrouping];
    MoCandidateGate *gate = MoCandidateGate.new;
    [gate useDocumentHistory:manager];
    [gate useDocumentHistory:manager];
    assert(!manager.isUndoRegistrationEnabled && other.isUndoRegistrationEnabled);
    __weak NSObject *released;
    @autoreleasepool {
        NSObject *payload = NSObject.new;
        released = payload;
        for (int i=0; i<20000; ++i) {
            [manager registerUndoWithTarget:owner handler:^(NSObject *obj) { calls += (int)payload.hash; }];
        }
    }
    assert(!released);
    [gate useDocumentHistory:other];
    assert(manager.isUndoRegistrationEnabled && !other.isUndoRegistrationEnabled);
    [gate useDocumentHistory:nil];
    [gate useDocumentHistory:nil];
    assert(other.isUndoRegistrationEnabled && manager.canUndo);
    [manager undo];
    assert(calls == 1);
    [manager beginUndoGrouping];
    [manager registerUndoWithTarget:owner handler:^(NSObject *obj){ calls += 2; }];
    [manager endUndoGrouping];
    [manager undo];
    assert(calls == 3);
    [manager disableUndoRegistration];
    [gate useDocumentHistory:manager];
    [gate useDocumentHistory:nil];
    assert(!manager.isUndoRegistrationEnabled);
    [manager enableUndoRegistration];
    [gate useDocumentHistory:manager];
    [manager disableUndoRegistration];
    [gate useDocumentHistory:nil];
    assert(!manager.isUndoRegistrationEnabled);
    [manager enableUndoRegistration];
    [gate useDocumentHistory:manager];
    gate = nil;
    assert(manager.isUndoRegistrationEnabled);
}

int main(void) {
    @autoreleasepool {
        testDocumentHistory();
        TestGate *gate = TestGate.new;
        TestWindow *view = TestWindow.new;
        view.delivered = NSMutableArray.new;
        view.times = NSMutableArray.new;
        gate.view = (id)view;
        gate.pending = NSMutableArray.new;
        NSEvent *n = key(view, @"n", NSEventTypeKeyDown);
        NSEvent *space = key(view, @" ", NSEventTypeKeyDown);
        NSEvent *up = key(view, @" ", NSEventTypeKeyUp);
        NSEvent *c = key(view, @"c", NSEventTypeKeyDown);
        NSEvent *e = key(view, @"e", NSEventTypeKeyDown);
        NSEvent *one = key(view, @"1", NSEventTypeKeyDown);

        // 输入源不匹配、英文直输、普通空格和修饰键直接交给应用。
        assert([gate handle:n] == n);
        assert([gate handle:space] == space);
        [gate reset];
        gate.eligible = YES;
        assert([gate handle:space] == space);
        [gate handle:n];
        [gate acknowledgeMarked:NO];
        assert([gate handle:space] == space);
        [gate handle:n];
        NSEvent *shortcut = key(view, @"s", NSEventTypeKeyDown);
        [(TestKey *)(id)shortcut setModifierFlags:NSEventModifierFlagCommand];
        assert([gate handle:shortcut] == shortcut);
        [gate reset];

        // 先收到空格和下一词，后收到当前词最后两键的回执。
        [gate handle:c];
        waitForTimers(lastLetterInterval + .01);
        [gate handle:n];
        assert(![gate handle:space]);
        assert(![gate handle:up]);
        assert(![gate handle:c]);
        assert(![gate handle:e]);
        [gate acknowledgeMarked:YES];
        waitForTimers(candidateInterval + .03);
        assert(!view.delivered.count);
        [gate acknowledgeMarked:YES];
        assert(!view.delivered.count);
        waitForTimers(candidateInterval + .12);
        assert([view.delivered isEqualToArray:(@[space, up, c, e])]);
        assert(view.times[3].doubleValue - view.times[2].doubleValue >= lastLetterInterval - .001);
        assert(gate.outstanding == 2);

        // 下一词数字确认后立即保存，必须先放行原键，再处理快捷键。
        [gate acknowledgeMarked:YES];
        [gate acknowledgeMarked:YES];
        assert(![gate handle:one]);
        assert([gate handle:shortcut] == shortcut);
        assert([view.delivered isEqualToArray:(@[space, up, c, e, one])]);

        // 已确认的长串前缀不占用下一词的时间。普通英文按原顺序放行。
        [gate handle:n];
        [gate acknowledgeMarked:NO];
        assert([gate handle:space] == space);

        // WebKit 回执丢失也要解锁，旧定时器不能重复提交。
        [gate handle:n];
        assert(![gate handle:space]);
        waitForTimers(replyTimeout + .08);
        assert(view.delivered.count == 6 && !gate.pending.count && !gate.outstanding);

        // 切走焦点后，不得往新控件重放上一个窗口的输入。
        [gate handle:n];
        [gate acknowledgeMarked:YES];
        assert(![gate handle:space]);
        gate.eligible = NO;
        waitForTimers(candidateInterval + .04);
        assert(view.delivered.count == 6 && !gate.pending.count);

        // 系统在队列空闲时批量送来的组合键也要保序，不能在同一时刻进入组字。
        gate.eligible = YES;
        assert([gate handle:c] == c);
        assert(![gate handle:e]);
        assert(gate.pending.count == 1);
        waitForTimers(lastLetterInterval + .05);
        assert(view.delivered.lastObject == e && !gate.pending.count);

        // 下一字母已知时，中间字母可追赶；最后一个字母到达之前仍需留出间隔。
        [gate reset];
        [view.times removeAllObjects];
        [view.delivered removeAllObjects];
        assert([gate handle:c] == c);
        assert(![gate handle:e]);
        assert(![gate handle:n]);
        assert(![gate handle:space]);
        waitForTimers(lastLetterInterval + replayInterval + .05);
        assert([view.delivered isEqualToArray:(@[e, n])]);
        assert(view.times[1].doubleValue - view.times[0].doubleValue >= lastLetterInterval - .001);
        for (int i = 0; i < 3; ++i) [gate acknowledgeMarked:YES];
        waitForTimers(candidateInterval + .05);
        assert([view.delivered isEqualToArray:(@[e, n, space])]);
    }
    return 0;
}
