// Runs inside Messages.app and shows Hal's typing indicator in a chat while he works.
//
// Apple has no public way to send "typing…". Messages can, through its private
// IMCore framework, so this small library is loaded into Messages when it starts
// (bin/hal-messages.sh; needs System Integrity Protection and library validation
// off, see README: Typing indicator). It takes no network input. It only watches
// one folder that Hal's own hook writes to. Messages is sandboxed, so the folder is
// inside its container:
//
//   ~/Library/Containers/com.apple.MobileSMS/Data/hal/state/typing/<chat slug>
//
// Each file's text is a chat guid. While the file exists and was touched in the last
// MAX_AGE seconds, Hal types in that chat: dots for ON seconds, a pause for OFF
// seconds, and round again, the way a person stops to think. Remove the file and it
// stops. Two limits make sure Hal can never be left typing: a file nobody touches
// goes stale, and no chat types for longer than MAX_RUN in one go.
#import <Foundation/Foundation.h>
#import <objc/message.h>
#import <objc/runtime.h>

static const NSTimeInterval POLL = 0.5;       // how often the folder is read
static const NSTimeInterval ON = 8;           // dots showing
static const NSTimeInterval OFF = 3;          // pause between bursts
static const NSTimeInterval MAX_AGE = 90;     // an untouched marker is ignored and deleted
static const NSTimeInterval MAX_RUN = 600;    // longest one marker may keep Hal typing

static NSString *Dir(void) {
  const char *env = getenv("HAL_TYPING_DIR");
  return env ? @(env) : [NSHomeDirectory() stringByAppendingPathComponent:@"hal/state/typing"];
}

static void Log(NSString *line) {
  NSString *path = [Dir() stringByAppendingPathComponent:@".log"];
  NSString *text = [NSString stringWithFormat:@"%@ %@\n", [NSDate date], line];
  NSFileHandle *h = [NSFileHandle fileHandleForWritingAtPath:path];
  if (!h) { [text writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:nil]; return; }
  [h seekToEndOfFile];
  [h writeData:[text dataUsingEncoding:NSUTF8StringEncoding]];
  [h closeFile];
}

// Everything goes through the runtime so this builds without Apple's private headers.
static BOOL SetTyping(NSString *guid, BOOL typing) {
  Class registryClass = NSClassFromString(@"IMChatRegistry");
  if (!registryClass) return NO;
  id registry = ((id (*)(id, SEL))objc_msgSend)(registryClass, NSSelectorFromString(@"sharedInstance"));
  SEL byGuid = NSSelectorFromString(@"existingChatWithGUID:");
  if (!registry || ![registry respondsToSelector:byGuid]) return NO;
  id chat = ((id (*)(id, SEL, id))objc_msgSend)(registry, byGuid, guid);
  SEL set = NSSelectorFromString(@"setLocalUserIsTyping:");
  if (!chat || ![chat respondsToSelector:set]) return NO;
  if (typing) {
    SEL supports = NSSelectorFromString(@"supportsSendingTypingIndicators");
    if ([chat respondsToSelector:supports] && !((BOOL (*)(id, SEL))objc_msgSend)(chat, supports)) {
      Log([NSString stringWithFormat:@"Messages says this chat can't send typing: %@", guid]);
    }
    // Group chats: this version of Messages may not send typing for them at all.
    SEL style = NSSelectorFromString(@"_chatStyleSupportsTypingAndCancelTypingIndicators");
    if ([chat respondsToSelector:style] && !((BOOL (*)(id, SEL))objc_msgSend)(chat, style)) {
      static NSMutableSet *told;
      if (!told) told = [NSMutableSet set];
      if (![told containsObject:guid]) { [told addObject:guid]; Log([NSString stringWithFormat:@"this macOS doesn't send typing in this kind of chat: %@", guid]); }
    }
    // Messages ignores "start" when it thinks typing is already on, which happens
    // after it was restarted mid-typing or has a draft in its window. Switch it off
    // first so the dots really go out.
    SEL already = NSSelectorFromString(@"localUserIsTyping");
    if ([chat respondsToSelector:already] && ((BOOL (*)(id, SEL))objc_msgSend)(chat, already)) {
      ((void (*)(id, SEL, BOOL))objc_msgSend)(chat, set, NO);
    }
  }
  ((void (*)(id, SEL, BOOL))objc_msgSend)(chat, set, typing);
  return YES;
}

// Hal only types when a marker says so. Anything else that has Messages showing
// him as typing (text left in its window, a state left over from before a
// restart) is switched off here, so he is never typing with nobody working.
static void Sweep(NSSet<NSString *> *typingNow) {
  Class registryClass = NSClassFromString(@"IMChatRegistry");
  id registry = registryClass ? ((id (*)(id, SEL))objc_msgSend)(registryClass, NSSelectorFromString(@"sharedInstance")) : nil;
  SEL all = NSSelectorFromString(@"allExistingChats");
  if (!registry || ![registry respondsToSelector:all]) return;
  SEL isTyping = NSSelectorFromString(@"localUserIsTyping");
  SEL set = NSSelectorFromString(@"setLocalUserIsTyping:");
  SEL guidOf = NSSelectorFromString(@"guid");
  for (id chat in ((NSArray * (*)(id, SEL))objc_msgSend)(registry, all)) {
    if (![chat respondsToSelector:isTyping] || ![chat respondsToSelector:set] || ![chat respondsToSelector:guidOf]) continue;
    if (!((BOOL (*)(id, SEL))objc_msgSend)(chat, isTyping)) continue;
    NSString *guid = ((NSString * (*)(id, SEL))objc_msgSend)(chat, guidOf);
    if (guid && [typingNow containsObject:guid]) continue;
    ((void (*)(id, SEL, BOOL))objc_msgSend)(chat, set, NO);
    Log([NSString stringWithFormat:@"switched off stray typing in %@", guid]);
  }
}

// Marker name -> chat guid, for every marker that is fresh.
static NSDictionary<NSString *, NSString *> *Markers(void) {
  NSFileManager *fm = NSFileManager.defaultManager;
  NSMutableDictionary *out = [NSMutableDictionary dictionary];
  for (NSString *name in [fm contentsOfDirectoryAtPath:Dir() error:nil] ?: @[]) {
    if ([name hasPrefix:@"."]) continue;
    NSString *path = [Dir() stringByAppendingPathComponent:name];
    NSDate *changed = [fm attributesOfItemAtPath:path error:nil][NSFileModificationDate];
    if (!changed) continue;
    if (-[changed timeIntervalSinceNow] > MAX_AGE) { [fm removeItemAtPath:path error:nil]; continue; }
    NSString *guid = [[NSString stringWithContentsOfFile:path encoding:NSUTF8StringEncoding error:nil]
                       stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
    if (guid.length && guid.length < 200) out[name] = guid;
  }
  return out;
}

// One marker being acted on: which chat, when it started, and whether dots show now.
@interface HalRun : NSObject
@property NSString *guid;
@property NSDate *started;
@property BOOL showing;
@end
@implementation HalRun
@end

static void Tick(NSMutableDictionary<NSString *, HalRun *> *runs) {
  NSDictionary<NSString *, NSString *> *markers = Markers();
  NSFileManager *fm = NSFileManager.defaultManager;
  for (NSString *name in [runs.allKeys copy]) {
    HalRun *run = runs[name];
    BOOL over = -[run.started timeIntervalSinceNow] > MAX_RUN;
    if (markers[name] && [markers[name] isEqualToString:run.guid] && !over) continue;
    if (run.showing) SetTyping(run.guid, NO);
    if (over) [fm removeItemAtPath:[Dir() stringByAppendingPathComponent:name] error:nil];
    [runs removeObjectForKey:name];
  }
  for (NSString *name in markers) {
    HalRun *run = runs[name];
    if (!run) {
      run = [HalRun new];
      run.guid = markers[name];
      run.started = [NSDate date];
      runs[name] = run;
    }
    NSTimeInterval into = fmod(-[run.started timeIntervalSinceNow], ON + OFF);
    BOOL want = into < ON;
    if (want == run.showing) continue;
    if (SetTyping(run.guid, want)) run.showing = want;
    else if (want) { Log([NSString stringWithFormat:@"no such chat: %@", run.guid]); [fm removeItemAtPath:[Dir() stringByAppendingPathComponent:name] error:nil]; }
  }
  // Proof of life for bin/hal-messages.sh: this Messages has the helper in it.
  static int beat = 0;
  if (beat++ % 10 == 0) {
    NSMutableSet *showing = [NSMutableSet set];
    for (HalRun *run in runs.allValues) if (run.showing) [showing addObject:run.guid];
    Sweep(showing);
    [[NSString stringWithFormat:@"%d", getpid()] writeToFile:[Dir() stringByAppendingPathComponent:@".alive"] atomically:YES encoding:NSUTF8StringEncoding error:nil];
  }
}

__attribute__((constructor)) static void HalTypingStart(void) {
  @autoreleasepool {
    NSString *bundle = NSBundle.mainBundle.bundleIdentifier;
    if (![bundle isEqualToString:@"com.apple.MobileSMS"] && ![bundle isEqualToString:@"com.apple.iChat"]) return;
    [NSFileManager.defaultManager createDirectoryAtPath:Dir() withIntermediateDirectories:YES attributes:nil error:nil];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(8 * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
      Log([NSString stringWithFormat:@"loaded into %@; IMChatRegistry %@", bundle, NSClassFromString(@"IMChatRegistry") ? @"found" : @"MISSING"]);
      NSMutableDictionary *runs = [NSMutableDictionary dictionary];
      dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, dispatch_get_main_queue());
      dispatch_source_set_timer(timer, DISPATCH_TIME_NOW, (uint64_t)(POLL * NSEC_PER_SEC), (uint64_t)(0.1 * NSEC_PER_SEC));
      dispatch_source_set_event_handler(timer, ^{ Tick(runs); });
      dispatch_resume(timer);
      // Keep the timer alive for the life of the app.
      objc_setAssociatedObject(NSBundle.mainBundle, "hal.typing.timer", timer, OBJC_ASSOCIATION_RETAIN);
    });
  }
}
