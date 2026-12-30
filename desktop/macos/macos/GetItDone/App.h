#import <Cocoa/Cocoa.h>
#import <UserNotifications/UserNotifications.h>

@interface App : NSObject <NSApplicationDelegate, NSWindowDelegate, UNUserNotificationCenterDelegate>

@property(nonatomic, readonly) NSWindow *window;
/// Whoever wants to know which notification was opened, until one is.
@property(nonatomic, copy) void (^onOpened)(NSString *identifier);

- (void)show;

@end
