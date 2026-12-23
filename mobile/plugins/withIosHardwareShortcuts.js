const fs = require('fs');
const path = require('path');
const { IOSConfig, withDangerousMod, withXcodeProject } = require('@expo/config-plugins');

const HEADER_FILENAME = 'FugueKeyCommands.h';
const SOURCE_FILENAME = 'FugueKeyCommands.m';

function renderFugueKeyCommandsHeader() {
  return `#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface FugueKeyCommands : RCTEventEmitter <RCTBridgeModule>
@end
`;
}

function renderFugueKeyCommandsSource() {
  return `#import "${HEADER_FILENAME}"
#import <objc/runtime.h>
#import <UIKit/UIKit.h>

static NSString *const kFugueShortcutEventName = @"FugueHardwareShortcut";
static __weak FugueKeyCommands *sActiveEmitter = nil;

@interface FugueKeyCommands ()
@property (nonatomic, assign) BOOL hasJsListeners;
- (void)emitShortcutAction:(NSString *)action;
@end

static NSArray<UIKeyCommand *> *FugueBuildRegisteredKeyCommands(void) {
  static NSArray<UIKeyCommand *> *commands = nil;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    NSArray<NSDictionary *> *specs = @[
      @{ @"input": @"n", @"flags": @(UIKeyModifierCommand), @"action": @"new_chat", @"title": @"New Chat" },
      @{ @"input": @"k", @"flags": @(UIKeyModifierCommand), @"action": @"open_command_palette", @"title": @"Command Palette" },
      @{ @"input": @"\\\\", @"flags": @(UIKeyModifierCommand), @"action": @"toggle_left_sidebar", @"title": @"Toggle Sidebar" },
      @{ @"input": @"b", @"flags": @(UIKeyModifierCommand | UIKeyModifierShift), @"action": @"toggle_right_workbench", @"title": @"Toggle Workbench" },
      @{ @"input": @",", @"flags": @(UIKeyModifierCommand), @"action": @"open_settings", @"title": @"Settings" },
      @{ @"input": UIKeyInputEscape, @"flags": @(0), @"action": @"dismiss_top_modal", @"title": @"Dismiss" },
      @{ @"input": @"\\r", @"flags": @(UIKeyModifierCommand), @"action": @"send_message", @"title": @"Send Message" },
      @{ @"input": @"\\r", @"flags": @(UIKeyModifierAlternate), @"action": @"steer_message", @"title": @"Steer Running Turn" }
    ];

    NSMutableArray<UIKeyCommand *> *built = [NSMutableArray arrayWithCapacity:specs.count];
    for (NSDictionary *spec in specs) {
      NSString *input = spec[@"input"];
      UIKeyModifierFlags flags = (UIKeyModifierFlags)[spec[@"flags"] integerValue];
      UIKeyCommand *cmd = nil;
      if (@available(iOS 13.0, *)) {
        cmd = [UIKeyCommand commandWithTitle:spec[@"title"]
                                       image:nil
                                      action:@selector(fugue_handleHardwareShortcut:)
                                       input:input
                               modifierFlags:flags
                                propertyList:spec[@"action"]];
      } else {
        cmd = [UIKeyCommand keyCommandWithInput:input
                                  modifierFlags:flags
                                         action:@selector(fugue_handleHardwareShortcut:)];
      }
      if (@available(iOS 15.0, *)) {
        cmd.wantsPriorityOverSystemBehavior = YES;
      }
      if (cmd != nil) {
        [built addObject:cmd];
      }
    }
    commands = [built copy];
  });
  return commands;
}

@interface UIViewController (FugueHardwareShortcuts)
@end

@implementation UIViewController (FugueHardwareShortcuts)

+ (void)fugue_installKeyCommandsSwizzle {
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    Method orig = class_getInstanceMethod([UIViewController class], @selector(keyCommands));
    Method swiz = class_getInstanceMethod([UIViewController class], @selector(fugue_keyCommands));
    if (orig != NULL && swiz != NULL) {
      method_exchangeImplementations(orig, swiz);
    }
  });
}

- (NSArray<UIKeyCommand *> *)fugue_keyCommands {
  NSArray<UIKeyCommand *> *existing = [self fugue_keyCommands];
  NSArray<UIKeyCommand *> *ours = FugueBuildRegisteredKeyCommands();
  if (existing.count == 0) {
    return ours;
  }
  return [existing arrayByAddingObjectsFromArray:ours];
}

- (void)fugue_handleHardwareShortcut:(UIKeyCommand *)sender {
  if (![sender.propertyList isKindOfClass:[NSString class]]) {
    return;
  }
  NSString *action = (NSString *)sender.propertyList;
  FugueKeyCommands *emitter = sActiveEmitter;
  if (emitter != nil) {
    [emitter emitShortcutAction:action];
  }
}

@end

@implementation FugueKeyCommands

RCT_EXPORT_MODULE(FugueKeyCommands)

+ (BOOL)requiresMainQueueSetup {
  return YES;
}

- (instancetype)init {
  self = [super init];
  if (self != nil) {
    sActiveEmitter = self;
    [UIViewController fugue_installKeyCommandsSwizzle];
  }
  return self;
}

- (void)invalidate {
  if (sActiveEmitter == self) {
    sActiveEmitter = nil;
  }
  [super invalidate];
}

- (NSArray<NSString *> *)supportedEvents {
  return @[kFugueShortcutEventName];
}

- (void)startObserving {
  self.hasJsListeners = YES;
  sActiveEmitter = self;
}

- (void)stopObserving {
  self.hasJsListeners = NO;
}

- (void)emitShortcutAction:(NSString *)action {
  if (!self.hasJsListeners || action.length == 0) {
    return;
  }
  [self sendEventWithName:kFugueShortcutEventName body:@{ @"action": action }];
}

@end
`;
}

function hasFileSafely(xcodeProject, filePath) {
  if (
    typeof xcodeProject.hasFile !== 'function' ||
    typeof xcodeProject.pbxFileReferenceSection !== 'function' ||
    !xcodeProject.pbxFileReferenceSection()
  ) {
    return false;
  }
  return Boolean(xcodeProject.hasFile(filePath));
}

/**
 * Pure idempotent Xcode project updater adding `FugueKeyCommands.h` (reference) and
 * `FugueKeyCommands.m` (compiled source) to the iOS app group via `@expo/config-plugins`.
 */
function applyIosHardwareShortcutsXcodeProject(xcodeProject, projectName) {
  const sourcePath = `${projectName}/${SOURCE_FILENAME}`;
  const headerPath = `${projectName}/${HEADER_FILENAME}`;

  if (!hasFileSafely(xcodeProject, headerPath)) {
    IOSConfig.XcodeUtils.addFileToGroupAndLink({
      filepath: headerPath,
      groupName: projectName,
      project: xcodeProject,
      addFileToProject({ project, file }) {
        project.addToPbxFileReferenceSection(file);
      }
    });
  }
  if (!hasFileSafely(xcodeProject, sourcePath)) {
    IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
      filepath: sourcePath,
      groupName: projectName,
      project: xcodeProject
    });
  }
  return xcodeProject;
}

/**
 * Expo Config Plugin: installs lightweight Objective-C `UIKeyCommand` bridge (`FugueKeyCommands`)
 * for iPadOS / Apple Silicon Mac shortcuts (`⌘N`, `⌘\`, `⌘⇧B`, `⌘,`, `Esc`, `⌘⏎`) while strictly
 * preserving bare `Enter` as newline for CJK IME safety.
 */
function withIosHardwareShortcuts(config) {
  config = withDangerousMod(config, [
    'ios',
    (modConfig) => {
      const projectRoot = modConfig.modRequest.projectRoot;
      const projectName = IOSConfig.XcodeUtils.getProjectName(projectRoot);
      const targetDir = path.join(projectRoot, 'ios', projectName);
      fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(
        path.join(targetDir, HEADER_FILENAME),
        renderFugueKeyCommandsHeader(),
        'utf8'
      );
      fs.writeFileSync(
        path.join(targetDir, SOURCE_FILENAME),
        renderFugueKeyCommandsSource(),
        'utf8'
      );
      return modConfig;
    }
  ]);

  config = withXcodeProject(config, (modConfig) => {
    const projectName = IOSConfig.XcodeUtils.getProjectName(modConfig.modRequest.projectRoot);
    applyIosHardwareShortcutsXcodeProject(modConfig.modResults, projectName);
    return modConfig;
  });

  return config;
}

withIosHardwareShortcuts.renderFugueKeyCommandsHeader = renderFugueKeyCommandsHeader;
withIosHardwareShortcuts.renderFugueKeyCommandsSource = renderFugueKeyCommandsSource;
withIosHardwareShortcuts.applyIosHardwareShortcutsXcodeProject =
  applyIosHardwareShortcutsXcodeProject;

module.exports = withIosHardwareShortcuts;
