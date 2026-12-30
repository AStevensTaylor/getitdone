#import "Host.h"

#import <AppKit/AppKit.h>
#import <CommonCrypto/CommonDigest.h>
#import <ImageIO/ImageIO.h>
#import <ServiceManagement/ServiceManagement.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <UserNotifications/UserNotifications.h>

#import "App.h"

using Resolve = RCTPromiseResolveBlock;
using Reject = RCTPromiseRejectBlock;

static void fail(Reject reject, NSString *message) {
  reject(@"getitdone", message, nil);
}

static NSString *json(NSDictionary *value) {
  return [[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:value options:0 error:nil] encoding:NSUTF8StringEncoding];
}

static App *app() {
  return (App *)NSApp.delegate;
}

/// Shrinks a picture and keeps it as a JPEG, upright and without the details that photos carry. nil when it can't be read.
static NSString *keep(NSURL *from, NSString *to, double longSide, NSString *name) {
  CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)from, nil);
  if (source == nil) {
    return nil;
  }
  NSDictionary *about = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, nil));
  const NSInteger width = [about[(id)kCGImagePropertyPixelWidth] integerValue], height = [about[(id)kCGImagePropertyPixelHeight] integerValue];
  // From 5 on, it's stored on its side
  const BOOL turned = [about[(id)kCGImagePropertyOrientation] integerValue] >= 5;
  NSString *type = [UTType typeWithIdentifier:(__bridge NSString *)CGImageSourceGetType(source) ?: @""].preferredMIMEType ?: @"";
  CGImageRef small = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef) @{
    (id)kCGImageSourceCreateThumbnailFromImageAlways : @YES,
    (id)kCGImageSourceCreateThumbnailWithTransform : @YES,
    (id)kCGImageSourceThumbnailMaxPixelSize : @(MIN(longSide, MAX(width, height))),
  });
  CFRelease(source);
  if (small == nil) {
    return nil;
  }
  // JPEG has no transparency: it would come out black
  const size_t w = CGImageGetWidth(small), h = CGImageGetHeight(small);
  CGColorSpaceRef colors = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGContextRef flat = CGBitmapContextCreate(nil, w, h, 8, 0, colors, (CGBitmapInfo)kCGImageAlphaNoneSkipLast);
  CGContextSetRGBFillColor(flat, 1, 1, 1, 1);
  CGContextFillRect(flat, CGRectMake(0, 0, w, h));
  CGContextDrawImage(flat, CGRectMake(0, 0, w, h), small);
  CGImageRef result = CGBitmapContextCreateImage(flat);
  CGContextRelease(flat);
  CGColorSpaceRelease(colors);
  CGImageRelease(small);

  NSMutableData *bytes = [NSMutableData new];
  CGImageDestinationRef out = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)bytes, (__bridge CFStringRef)UTTypeJPEG.identifier, 1, nil);
  CGImageDestinationAddImage(out, result, (__bridge CFDictionaryRef) @{(id)kCGImageDestinationLossyCompressionQuality : @0.88});
  const BOOL encoded = CGImageDestinationFinalize(out);
  CFRelease(out);
  CGImageRelease(result);
  [NSFileManager.defaultManager createDirectoryAtPath:to.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions : @0700} error:nil];
  if (!encoded || ![bytes writeToFile:to atomically:YES]) {
    return nil;
  }
  return json(@{@"width" : @(turned ? height : width), @"height" : @(turned ? width : height), @"name" : name, @"type" : type});
}

@implementation GetItDoneHost

RCT_EXPORT_MODULE(GetItDoneHost)

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:(const facebook::react::ObjCTurboModule::InitParams &)params {
  return std::make_shared<facebook::react::NativeHostSpecJSI>(params);
}

- (void)start:(Resolve)resolve reject:(Reject)reject {
  NSMutableData *random = [NSMutableData dataWithLength:8192];
  if (SecRandomCopyBytes(kSecRandomDefault, random.length, random.mutableBytes) != errSecSuccess) {
    return fail(reject, @"The system has no random numbers.");
  }
  NSString *support = NSSearchPathForDirectoriesInDomains(NSApplicationSupportDirectory, NSUserDomainMask, YES).firstObject;
  resolve(json(@{
    @"version" : [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"],
    @"folder" : [support stringByAppendingPathComponent:@"GetItDone"],
    @"timeZone" : NSTimeZone.localTimeZone.name,
    @"random" : [random base64EncodedStringWithOptions:0],
    @"captures" : @[ @"screen", @"pick" ],
    @"startsAtLogin" : @(SMAppService.mainAppService.status == SMAppServiceStatusEnabled),
    @"updates" : @"install",
    @"asset" : @"GetItDone-mac.zip",
  }));
}

- (void)read:(NSString *)path resolve:(Resolve)resolve reject:(Reject)reject {
  NSError *error = nil;
  NSData *bytes = [NSData dataWithContentsOfFile:path options:0 error:&error];
  if (bytes != nil) {
    resolve([bytes base64EncodedStringWithOptions:0]);
  } else if (error.code == NSFileReadNoSuchFileError) {
    resolve(nil);
  } else {
    fail(reject, error.localizedDescription);
  }
}

- (void)write:(NSString *)path base64:(NSString *)base64 resolve:(Resolve)resolve reject:(Reject)reject {
  NSError *error = nil;
  NSData *bytes = [[NSData alloc] initWithBase64EncodedString:base64 options:0];
  // What's in this folder signs in to the server, and signs photos
  [NSFileManager.defaultManager createDirectoryAtPath:path.stringByDeletingLastPathComponent withIntermediateDirectories:YES attributes:@{NSFilePosixPermissions : @0700} error:nil];
  if (![bytes writeToFile:path options:NSDataWritingAtomic error:&error]) {
    return fail(reject, error.localizedDescription);
  }
  [NSFileManager.defaultManager setAttributes:@{NSFilePosixPermissions : @0600} ofItemAtPath:path error:nil];
  resolve(nil);
}

- (void)remove:(NSString *)path resolve:(Resolve)resolve reject:(Reject)reject {
  [NSFileManager.defaultManager removeItemAtPath:path error:nil];
  resolve(nil);
}

- (void)capture:(NSString *)how path:(NSString *)path longSide:(double)longSide resolve:(Resolve)resolve reject:(Reject)reject {
  dispatch_async(dispatch_get_main_queue(), ^{
    // Without it, the picture would only have the wallpaper in it
    if (!CGPreflightScreenCaptureAccess() && !CGRequestScreenCaptureAccess()) {
      return fail(reject, @"Allow GetItDone under System Settings, Privacy & Security, Screen & System Audio Recording. Then quit the app, open it again, and try once more.");
    }
    NSWindow *window = app().window;
    const BOOL visible = window.visible;
    // The screen that the person has the app on, counted from the top left of the first one
    const NSRect screen = (window.screen ?: NSScreen.mainScreen).frame;
    const CGFloat top = NSMaxY(NSScreen.screens.firstObject.frame) - NSMaxY(screen);
    NSURL *shot = [[NSURL fileURLWithPath:NSTemporaryDirectory()] URLByAppendingPathComponent:[NSUUID.UUID.UUIDString stringByAppendingString:@".png"]];
    NSTask *task = [NSTask new];
    task.executableURL = [NSURL fileURLWithPath:@"/usr/sbin/screencapture"];
    task.arguments = [how isEqual:@"pick"]
        ? @[ @"-x", @"-i", shot.path ]
        : @[ @"-x", [NSString stringWithFormat:@"-R%.0f,%.0f,%.0f,%.0f", screen.origin.x, top, screen.size.width, screen.size.height], shot.path ];
    task.terminationHandler = ^(NSTask *) {
      const BOOL taken = [NSFileManager.defaultManager fileExistsAtPath:shot.path];
      NSString *kept = taken ? keep(shot, path, longSide, @"screenshot.png") : nil;
      [NSFileManager.defaultManager removeItemAtURL:shot error:nil];
      dispatch_async(dispatch_get_main_queue(), ^{
        if (visible) {
          [app() show];
        }
        if (kept != nil) {
          resolve(kept);
        } else if (!taken && [how isEqual:@"pick"]) {
          resolve(nil);
        } else {
          fail(reject, @"The screen couldn't be captured.");
        }
      });
    };
    [window orderOut:nil];
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 400 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
      NSError *error = nil;
      if (![task launchAndReturnError:&error]) {
        [app() show];
        fail(reject, error.localizedDescription);
      }
    });
  });
}

- (void)pick:(NSString *)path longSide:(double)longSide resolve:(Resolve)resolve reject:(Reject)reject {
  dispatch_async(dispatch_get_main_queue(), ^{
    NSOpenPanel *panel = NSOpenPanel.openPanel;
    panel.allowedContentTypes = @[ UTTypeImage ];
    [panel beginSheetModalForWindow:app().window
                  completionHandler:^(NSModalResponse response) {
                    NSURL *file = panel.URL;
                    if (response != NSModalResponseOK || file == nil) {
                      return resolve(nil);
                    }
                    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
                      NSString *kept = keep(file, path, longSide, file.lastPathComponent);
                      if (kept != nil) {
                        resolve(kept);
                      } else {
                        fail(reject, @"That photo can't be opened. Try a JPEG or PNG.");
                      }
                    });
                  }];
  });
}

- (void)notify:(NSString *)identifier title:(NSString *)title body:(NSString *)body resolve:(Resolve)resolve reject:(Reject)reject {
  UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
  [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound
                        completionHandler:^(BOOL granted, NSError *) {
                          if (!granted) {
                            return fail(reject, @"Notifications are off for GetItDone, under System Settings, Notifications.");
                          }
                          UNMutableNotificationContent *content = [UNMutableNotificationContent new];
                          content.title = title;
                          content.body = body;
                          content.sound = UNNotificationSound.defaultSound;
                          [center addNotificationRequest:[UNNotificationRequest requestWithIdentifier:identifier content:content trigger:nil]
                                   withCompletionHandler:^(NSError *error) {
                                     if (error != nil) {
                                       fail(reject, error.localizedDescription);
                                     } else {
                                       resolve(nil);
                                     }
                                   }];
                        }];
}

- (void)dismiss:(NSString *)identifier resolve:(Resolve)resolve reject:(Reject)reject {
  [UNUserNotificationCenter.currentNotificationCenter removeDeliveredNotificationsWithIdentifiers:@[ identifier ]];
  resolve(nil);
}

- (void)opened:(Resolve)resolve reject:(Reject)reject {
  dispatch_async(dispatch_get_main_queue(), ^{
    app().onOpened = ^(NSString *identifier) {
      resolve(identifier);
    };
  });
}

- (void)startAtLogin:(BOOL)on resolve:(Resolve)resolve reject:(Reject)reject {
  NSError *error = nil;
  SMAppService *service = SMAppService.mainAppService;
  if (on ? [service registerAndReturnError:&error] : [service unregisterAndReturnError:&error]) {
    resolve(nil);
  } else {
    fail(reject, error.localizedDescription);
  }
}

- (void)update:(NSString *)url sha256:(NSString *)sha256 resolve:(Resolve)resolve reject:(Reject)reject {
  NSURL *here = NSBundle.mainBundle.bundleURL;
  NSFileManager *files = NSFileManager.defaultManager;
  // Opened straight from the downloads, macOS runs it from a hidden copy that can't be replaced
  if ([here.path containsString:@"/AppTranslocation/"] || ![files isWritableFileAtPath:here.path.stringByDeletingLastPathComponent]) {
    return fail(reject, @"Move GetItDone to your Applications folder first, and open it from there.");
  }
  NSURLSessionDownloadTask *task = [NSURLSession.sharedSession downloadTaskWithURL:[NSURL URLWithString:url] completionHandler:^(NSURL *zip, NSURLResponse *response, NSError *error) {
    NSData *bytes = zip != nil && [(NSHTTPURLResponse *)response statusCode] == 200 ? [NSData dataWithContentsOfURL:zip] : nil;
    if (bytes == nil) {
      return fail(reject, @"The update couldn't be downloaded. Try again later.");
    }
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(bytes.bytes, (CC_LONG)bytes.length, digest);
    NSMutableString *hex = [NSMutableString new];
    for (const unsigned char byte : digest) {
      [hex appendFormat:@"%02x", byte];
    }
    if (![hex isEqualToString:sha256]) {
      return fail(reject, @"The update isn't what GitHub says it should be, so it wasn't installed.");
    }
    NSError *problem = nil;
    // On the same disk as the app, so that it can take its place in one go
    NSURL *beside = [files URLForDirectory:NSItemReplacementDirectory inDomain:NSUserDomainMask appropriateForURL:here create:YES error:&problem];
    NSURL *copy = [beside URLByAppendingPathComponent:@"update.zip"];
    if (beside == nil || ![bytes writeToURL:copy options:0 error:&problem]) {
      return fail(reject, problem.localizedDescription);
    }
    NSTask *unpack = [NSTask launchedTaskWithExecutableURL:[NSURL fileURLWithPath:@"/usr/bin/ditto"] arguments:@[ @"-x", @"-k", copy.path, beside.path ] error:&problem terminationHandler:nil];
    [unpack waitUntilExit];
    NSURL *fresh = [beside URLByAppendingPathComponent:@"GetItDone.app"];
    const BOOL ours = [[NSBundle bundleWithURL:fresh].bundleIdentifier isEqual:NSBundle.mainBundle.bundleIdentifier];
    if (!ours || ![files replaceItemAtURL:here withItemAtURL:fresh backupItemName:nil options:0 resultingItemURL:nil error:&problem]) {
      return fail(reject, problem.localizedDescription ?: @"The update couldn't be unpacked.");
    }
    [files removeItemAtURL:beside error:nil];
    // Something else has to open it again, once this one is gone
    NSString *script = @"while kill -0 \"$1\" 2>/dev/null; do sleep 0.2; done; open \"$2\"";
    [NSTask launchedTaskWithExecutableURL:[NSURL fileURLWithPath:@"/bin/sh"] arguments:@[ @"-c", script, @"sh", @(NSProcessInfo.processInfo.processIdentifier).stringValue, here.path ] error:nil terminationHandler:nil];
    resolve(nil);
    dispatch_async(dispatch_get_main_queue(), ^{
      [NSApp terminate:nil];
    });
  }];
  [task resume];
}

@end
