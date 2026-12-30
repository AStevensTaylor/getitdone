// The app itself: one window with React Native in it, that stays around when it's closed, so that reminders still come.

#import "App.h"

#import <RCTDefaultReactNativeFactoryDelegate.h>
#import <RCTReactNativeFactory.h>
#import <React/RCTBundleURLProvider.h>
#import <ReactAppDependencyProvider/RCTAppDependencyProvider.h>

@interface AppFactory : RCTDefaultReactNativeFactoryDelegate
@end

@implementation AppFactory
- (NSURL *)sourceURLForBridge:(RCTBridge *)bridge {
  return [self bundleURL];
}
- (NSURL *)bundleURL {
#if DEBUG
  return [RCTBundleURLProvider.sharedSettings jsBundleURLForBundleRoot:@"index"];
#else
  return [NSBundle.mainBundle URLForResource:@"main" withExtension:@"jsbundle"];
#endif
}
@end

@implementation App {
  AppFactory *_delegate;
  RCTReactNativeFactory *_factory;
  id _awake;
  /// Notifications opened before JavaScript asked.
  NSMutableArray<NSString *> *_opened;
}

static NSMenuItem *item(NSMenu *menu, NSString *title, SEL action, NSString *key) {
  return [menu addItemWithTitle:title action:action keyEquivalent:key];
}

- (void)makeMenu {
  NSMenu *bar = [NSMenu new];
  NSMenu * (^add)(NSString *) = ^(NSString *title) {
    NSMenu *menu = [[NSMenu alloc] initWithTitle:title];
    [bar addItemWithTitle:title action:nil keyEquivalent:@""].submenu = menu;
    return menu;
  };
  NSMenu *app = add(@"GetItDone");
  item(app, @"About GetItDone", @selector(orderFrontStandardAboutPanel:), @"");
  [app addItem:NSMenuItem.separatorItem];
  item(app, @"Hide GetItDone", @selector(hide:), @"h");
  item(app, @"Quit GetItDone", @selector(terminate:), @"q");
  // Without these, the keys for them do nothing in text fields
  NSMenu *edit = add(@"Edit");
  item(edit, @"Undo", NSSelectorFromString(@"undo:"), @"z");
  item(edit, @"Redo", NSSelectorFromString(@"redo:"), @"Z");
  [edit addItem:NSMenuItem.separatorItem];
  item(edit, @"Cut", @selector(cut:), @"x");
  item(edit, @"Copy", @selector(copy:), @"c");
  item(edit, @"Paste", @selector(paste:), @"v");
  item(edit, @"Select All", @selector(selectAll:), @"a");
  NSMenu *window = add(@"Window");
  item(window, @"Minimize", @selector(performMiniaturize:), @"m");
  item(window, @"Close", @selector(performClose:), @"w");
  item(window, @"GetItDone", @selector(show), @"0").target = self;
  NSApp.mainMenu = bar;
  NSApp.windowsMenu = window;
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
  [self makeMenu];
  _opened = [NSMutableArray new];
  UNUserNotificationCenter.currentNotificationCenter.delegate = self;
  // Reminders are JavaScript timers, which a sleeping app runs late
  _awake = [NSProcessInfo.processInfo beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep reason:@"Reminders"];

  _delegate = [AppFactory new];
  _delegate.dependencyProvider = [RCTAppDependencyProvider new];
  _factory = [[RCTReactNativeFactory alloc] initWithDelegate:_delegate];

  _window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 720, 860)
                                        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
                                          backing:NSBackingStoreBuffered
                                            defer:NO];
  _window.title = @"GetItDone";
  _window.releasedWhenClosed = NO;
  _window.delegate = self;
  // Hiding it for a picture of the screen would leave an empty one
  _window.collectionBehavior = NSWindowCollectionBehaviorFullScreenNone;
  _window.contentMinSize = NSMakeSize(360, 480);
  _window.contentView = [_factory.rootViewFactory viewWithModuleName:@"GetItDone" initialProperties:@{} launchOptions:@{}];
  [_window center];
  _window.frameAutosaveName = @"Main";

  // Opened by the system at sign-in: stay in the background until the person wants it
  NSAppleEventDescriptor *event = NSAppleEventManager.sharedAppleEventManager.currentAppleEvent;
  const BOOL atLogin = event.eventID == kAEOpenApplication && [event paramDescriptorForKeyword:keyAEPropData].enumCodeValue == keyAELaunchedAsLogInItem;
  if (!atLogin) {
    [self show];
  }
}

- (void)show {
  [_window makeKeyAndOrderFront:nil];
  [NSApp activateIgnoringOtherApps:YES];
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)visible {
  [self show];
  return NO;
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
  return NO;
}

- (BOOL)applicationSupportsSecureRestorableState:(NSApplication *)app {
  return YES;
}

- (void)setOnOpened:(void (^)(NSString *))onOpened {
  _onOpened = [onOpened copy];
  [self giveOpened];
}

- (void)giveOpened {
  if (_onOpened == nil || _opened.count == 0) {
    return;
  }
  void (^then)(NSString *) = _onOpened;
  NSString *identifier = _opened.firstObject;
  [_opened removeObjectAtIndex:0];
  _onOpened = nil;
  then(identifier);
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center willPresentNotification:(UNNotification *)notification withCompletionHandler:(void (^)(UNNotificationPresentationOptions))done {
  done(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList | UNNotificationPresentationOptionSound);
}

- (void)userNotificationCenter:(UNUserNotificationCenter *)center didReceiveNotificationResponse:(UNNotificationResponse *)response withCompletionHandler:(void (^)(void))done {
  NSString *identifier = response.notification.request.identifier;
  dispatch_async(dispatch_get_main_queue(), ^{
    [self show];
    [self->_opened addObject:identifier];
    [self giveOpened];
  });
  done();
}

@end

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    // The application only refers to it weakly
    static App *app = [App new];
    NSApplication.sharedApplication.delegate = app;
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    [NSApp run];
  }
  return 0;
}
