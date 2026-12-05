// Runs inside Messages.app and does the few things Hal can't do from outside it:
// show the typing indicator while he works, mark a chat read, react to a message
// with a tapback, and answer one message as a threaded reply.
//
// Apple has no public way to do any of these. Messages can, through its private
// IMCore framework, so this small library is loaded into Messages when it starts
// (bin/hal-messages.sh; needs System Integrity Protection and library validation
// off, see README: Messages helper). It takes no network input. It only watches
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
//
// The other actions are one-off commands, dropped next to it as small JSON files:
//
//   .../hal/state/commands/<id>.json    {"action":"read","chat":"<guid>"}
//                                       {"action":"tapback","chat":…,"message":"<guid>","kind":"love"}
//                                       {"action":"reply","chat":…,"message":"<guid>","text":"…"}
//
// Each is run once and answered in <id>.out as {"ok":true|false,"detail":"…"}.
#import <Foundation/Foundation.h>
#import <dlfcn.h>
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

static NSString *CommandDir(void) {
  return [[Dir() stringByDeletingLastPathComponent] stringByAppendingPathComponent:@"commands"];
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
static id Send0(id target, NSString *selector) {
  SEL sel = NSSelectorFromString(selector);
  return target && [target respondsToSelector:sel] ? ((id (*)(id, SEL))objc_msgSend)(target, sel) : nil;
}

static id ChatFor(NSString *guid) {
  Class registryClass = NSClassFromString(@"IMChatRegistry");
  if (!registryClass || !guid.length) return nil;
  id registry = ((id (*)(id, SEL))objc_msgSend)(registryClass, NSSelectorFromString(@"sharedInstance"));
  SEL byGuid = NSSelectorFromString(@"existingChatWithGUID:");
  if (!registry || ![registry respondsToSelector:byGuid]) return nil;
  return ((id (*)(id, SEL, id))objc_msgSend)(registry, byGuid, guid);
}

static BOOL SetTyping(NSString *guid, BOOL typing) {
  id chat = ChatFor(guid);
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

// ---- one-off commands ---------------------------------------------------------

static void Answer(NSString *name, BOOL ok, NSString *detail) {
  NSData *json = [NSJSONSerialization dataWithJSONObject:@{@"ok": @(ok), @"detail": detail ?: @""} options:0 error:nil];
  [json writeToFile:[CommandDir() stringByAppendingPathComponent:[name stringByAppendingPathExtension:@"out"]] atomically:YES];
  if (!ok) Log([NSString stringWithFormat:@"command %@ failed: %@", name, detail]);
}

// The part of a message a tapback or reply attaches to: its first part, or the
// first picture of a gallery.
static id FirstPart(id message) {
  id items = Send0(Send0(message, @"_imMessageItem"), @"_newChatItems");
  NSArray *list = [items isKindOfClass:NSArray.class] ? items : (items ? @[items] : @[]);
  SEL range = NSSelectorFromString(@"messagePartRange");
  for (id item in list) {
    NSArray *gallery = Send0(item, @"aggregateAttachmentParts");
    if ([gallery isKindOfClass:NSArray.class] && gallery.count) return gallery[0];
    if ([item respondsToSelector:range]) return item;
  }
  return nil;
}

// Builds an IMMessage with one of Messages' long constructors. `fill` sets the
// arguments after the nine every constructor shares.
static id NewMessage(NSString *selector, NSAttributedString *text, unsigned long long flags, void (^fill)(NSInvocation *inv)) {
  Class cls = NSClassFromString(@"IMMessage");
  SEL sel = NSSelectorFromString(selector);
  if (!cls || ![cls instancesRespondToSelector:sel]) return nil;
  id target = [cls alloc];
  NSInvocation *inv = [NSInvocation invocationWithMethodSignature:[cls instanceMethodSignatureForSelector:sel]];
  inv.target = target;
  inv.selector = sel;
  id none = nil;
  [inv setArgument:&none atIndex:2];   // sender
  [inv setArgument:&none atIndex:3];   // time
  [inv setArgument:&text atIndex:4];   // text
  [inv setArgument:&none atIndex:5];   // messageSubject
  [inv setArgument:&none atIndex:6];   // fileTransferGUIDs
  [inv setArgument:&flags atIndex:7];  // flags
  [inv setArgument:&none atIndex:8];   // error
  [inv setArgument:&none atIndex:9];   // guid
  [inv setArgument:&none atIndex:10];  // subject
  fill(inv);
  [inv retainArguments];
  [inv invoke];
  __unsafe_unretained id made = nil;
  [inv getReturnValue:&made];
  return made;
}

static NSDictionary<NSString *, NSArray *> *Tapbacks(void) {
  return @{@"love": @[@2000, @"Loved "], @"like": @[@2001, @"Liked "], @"dislike": @[@2002, @"Disliked "],
           @"laugh": @[@2003, @"Laughed at "], @"emphasize": @[@2004, @"Emphasized "], @"question": @[@2005, @"Questioned "]};
}

static void RunCommand(NSString *name, NSDictionary *cmd) {
  NSString *action = cmd[@"action"], *chatGuid = cmd[@"chat"], *messageGuid = cmd[@"message"];
  id chat = [chatGuid isKindOfClass:NSString.class] ? ChatFor(chatGuid) : nil;
  if (!chat) { Answer(name, NO, @"Messages has no such chat"); return; }

  if ([action isEqualToString:@"read"]) {
    SEL mark = NSSelectorFromString(@"markAllMessagesAsRead");
    if (![chat respondsToSelector:mark]) { Answer(name, NO, @"this macOS can't mark a chat read"); return; }
    ((void (*)(id, SEL))objc_msgSend)(chat, mark);
    Answer(name, YES, @"marked read");
    return;
  }

  BOOL tapback = [action isEqualToString:@"tapback"], reply = [action isEqualToString:@"reply"];
  if (!tapback && !reply) { Answer(name, NO, @"unknown action"); return; }
  if (![messageGuid isKindOfClass:NSString.class] || !messageGuid.length) { Answer(name, NO, @"no message given"); return; }
  id history = Send0(NSClassFromString(@"IMChatHistoryController"), @"sharedInstance");
  SEL load = NSSelectorFromString(@"loadMessageWithGUID:completionBlock:");
  SEL send = NSSelectorFromString(@"sendMessage:");
  if (!history || ![history respondsToSelector:load] || ![chat respondsToSelector:send]) { Answer(name, NO, @"this macOS can't look up a message"); return; }

  ((void (*)(id, SEL, id, id))objc_msgSend)(history, load, messageGuid, ^(id message) {
    dispatch_async(dispatch_get_main_queue(), ^{
      @try {
        if (!message) { Answer(name, NO, @"Messages can't find that message"); return; }
        id part = FirstPart(message);
        id made = nil;
        if (tapback) {
          NSArray *kind = Tapbacks()[[cmd[@"kind"] isKindOfClass:NSString.class] ? cmd[@"kind"] : @""];
          if (!kind) { Answer(name, NO, @"unknown kind of tapback"); return; }
          BOOL remove = [cmd[@"remove"] boolValue];
          long long type = [kind[0] longLongValue] + (remove ? 1000 : 0);
          NSAttributedString *quoted = Send0(part, @"text") ?: Send0(message, @"text");
          NSString *plain = quoted.string ?: @"";
          BOOL attachment = !plain.length || [plain isEqualToString:@"\ufffc"];
          NSString *said = [NSString stringWithFormat:@"%@%@", remove ? @"Removed a reaction from " : kind[1], attachment ? @"an attachment" : [NSString stringWithFormat:@"“%@”", plain]];
          NSString *target = part ? [NSString stringWithFormat:@"p:0/%@", messageGuid] : messageGuid;
          NSRange range = NSMakeRange(0, MAX(plain.length, 1));
          SEL partRange = NSSelectorFromString(@"messagePartRange");
          if (part && [part respondsToSelector:partRange]) range = ((NSRange (*)(id, SEL))objc_msgSend)(part, partRange);
          NSDictionary *summary = attachment ? @{} : @{@"amc": @1, @"ams": plain};
          made = NewMessage(@"initWithSender:time:text:messageSubject:fileTransferGUIDs:flags:error:guid:subject:associatedMessageGUID:associatedMessageType:associatedMessageRange:messageSummaryInfo:",
                            [[NSAttributedString alloc] initWithString:said], 0x5, ^(NSInvocation *inv) {
            NSString *t = target; long long ty = type; NSRange r = range; NSDictionary *sum = summary;
            [inv setArgument:&t atIndex:11];
            [inv setArgument:&ty atIndex:12];
            [inv setArgument:&r atIndex:13];
            [inv setArgument:&sum atIndex:14];
          });
        } else {
          NSString *body = [cmd[@"text"] isKindOfClass:NSString.class] ? cmd[@"text"] : @"";
          if (!body.length || body.length > 4000) { Answer(name, NO, @"the reply needs text, 4000 characters at most"); return; }
          NSString *thread = Send0(message, @"threadIdentifier");
          if (!thread && part) {
            NSString *(*create)(id) = dlsym(RTLD_DEFAULT, "IMCreateThreadIdentifierForMessagePartChatItem");
            if (create) thread = create(part);
          }
          if (!thread) { Answer(name, NO, @"Messages can't thread onto that message"); return; }
          NSAttributedString *text = [[NSAttributedString alloc] initWithString:body attributes:@{@"__kIMMessagePartAttributeName": @0}];
          made = NewMessage(@"initWithSender:time:text:messageSubject:fileTransferGUIDs:flags:error:guid:subject:balloonBundleID:payloadData:expressiveSendStyleID:",
                            text, 0x100005, ^(NSInvocation *inv) {
            id none = nil;
            [inv setArgument:&none atIndex:11];
            [inv setArgument:&none atIndex:12];
            [inv setArgument:&none atIndex:13];
          });
          SEL setThread = NSSelectorFromString(@"setThreadIdentifier:");
          if (made && [made respondsToSelector:setThread]) ((void (*)(id, SEL, id))objc_msgSend)(made, setThread, thread);
          else made = nil;
        }
        if (!made) { Answer(name, NO, @"this macOS builds messages differently; the helper needs updating"); return; }
        ((void (*)(id, SEL, id))objc_msgSend)(chat, send, made);
        Answer(name, YES, tapback ? @"reacted" : @"sent");
      } @catch (NSException *e) {
        Answer(name, NO, [NSString stringWithFormat:@"Messages raised %@: %@", e.name, e.reason]);
      }
    });
  });
}

// Runs every waiting command once, and clears answers nobody collected.
static void Commands(void) {
  NSFileManager *fm = NSFileManager.defaultManager;
  for (NSString *file in [fm contentsOfDirectoryAtPath:CommandDir() error:nil] ?: @[]) {
    NSString *path = [CommandDir() stringByAppendingPathComponent:file];
    if ([file.pathExtension isEqualToString:@"out"]) {
      NSDate *made = [fm attributesOfItemAtPath:path error:nil][NSFileModificationDate];
      if (made && -[made timeIntervalSinceNow] > 300) [fm removeItemAtPath:path error:nil];
      continue;
    }
    if (![file.pathExtension isEqualToString:@"json"]) continue;
    NSData *data = [NSData dataWithContentsOfFile:path];
    [fm removeItemAtPath:path error:nil];   // first, so a command can never run twice
    NSString *name = file.stringByDeletingPathExtension;
    id cmd = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    if (![cmd isKindOfClass:NSDictionary.class]) { Answer(name, NO, @"not a command"); continue; }
    @try { RunCommand(name, cmd); } @catch (NSException *e) { Answer(name, NO, [NSString stringWithFormat:@"Messages raised %@: %@", e.name, e.reason]); }
  }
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
  Commands();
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
    [NSFileManager.defaultManager createDirectoryAtPath:CommandDir() withIntermediateDirectories:YES attributes:nil error:nil];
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
