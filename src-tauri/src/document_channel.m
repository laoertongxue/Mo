#import <WebKit/WebKit.h>

// 生命周期由当前主 WKWebView 管理，串行队列只处理已打开文稿的局部请求。
extern void mo_editor_call(const void *, const uint8_t *, size_t, void *,
                           void (*)(void *, const uint8_t *, size_t, bool));
extern void mo_editor_release(void *);
typedef void (^MoEditorReply)(id, NSString *);

static void editorResult(void *reply, const uint8_t *bytes, size_t n, bool ok) {
    MoEditorReply finish = (__bridge MoEditorReply)reply;
    NSString *text = [[NSString alloc] initWithBytes:bytes length:n encoding:NSUTF8StringEncoding];
    dispatch_async(dispatch_get_main_queue(), ^{
        if (ok && text) finish(text, nil);
        else finish(nil, text ?: @"文稿响应无法解码");
    });
}

API_AVAILABLE(macos(11.0))
@interface MoDocumentChannel : NSObject<WKScriptMessageHandlerWithReply>
@property(nonatomic, weak) WKWebView *view;
@property(nonatomic, copy) NSString *key;
@property(nonatomic, strong) NSURL *origin;
@property(nonatomic, strong) dispatch_queue_t queue;
@property(nonatomic) void *context;
@end

@implementation MoDocumentChannel
- (void)dealloc {
    if (_context) mo_editor_release(_context);
}
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message
                 replyHandler:(MoEditorReply)reply {
    (void)controller;
    NSArray *parts = [message.body isKindOfClass:NSArray.class] ? message.body : nil;
    WKSecurityOrigin *sender = message.frameInfo.securityOrigin;
    if (!_view || message.webView != _view || !message.frameInfo.mainFrame ||
        ![sender.protocol isEqualToString:_origin.scheme] || ![sender.host isEqualToString:_origin.host] ||
        sender.port != _origin.port.integerValue || parts.count != 2 ||
        ![_key isEqual:parts.firstObject] || ![parts.lastObject isKindOfClass:NSString.class]) {
        reply(nil, @"文稿通道无效");
        return;
    }
    NSString *text = parts.lastObject;
    dispatch_async(_queue, ^{
        @autoreleasepool {
            NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
            if (!data.length) { editorResult((__bridge void *)reply, NULL, 0, false); return; }
            mo_editor_call(self.context, data.bytes, data.length, (__bridge void *)reply, editorResult);
        }
    });
}
@end

bool mo_connect_editor(void *view, void *context, const char *key) {
    if (@available(macOS 11.0, *)) {
        WKWebView *web = (__bridge WKWebView *)view;
        NSURL *url = web.URL;
        if (!url.host.length || !url.scheme.length) return false;
        WKUserContentController *controller = web.configuration.userContentController;
        MoDocumentChannel *channel = [MoDocumentChannel new];
        channel.key = [NSString stringWithUTF8String:key];
        channel.view = web;
        channel.origin = url;
        channel.queue = dispatch_queue_create("com.markeditor.editor", DISPATCH_QUEUE_SERIAL);
        channel.context = context;
        [controller removeScriptMessageHandlerForName:@"moDocument" contentWorld:WKContentWorld.pageWorld];
        [controller addScriptMessageHandlerWithReply:channel contentWorld:WKContentWorld.pageWorld name:@"moDocument"];
        return true;
    }
    return false;
}
