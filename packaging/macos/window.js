// The window with the progress bar, for `osascript -l JavaScript`: <progress file> <title> <text> <cancel>.
// Ends when the file says `done`, or with 0 when somebody cancels.
ObjC.import('Cocoa');

function run([file, title, text, cancel]) {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyRegular);

  const window = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(
    $.NSMakeRect(0, 0, 440, 140), $.NSWindowStyleMaskTitled, $.NSBackingStoreBuffered, false);
  window.title = title;
  const label = $.NSTextField.wrappingLabelWithString(text);
  label.frame = $.NSMakeRect(20, 80, 400, 44);
  const bar = $.NSProgressIndicator.alloc.initWithFrame($.NSMakeRect(20, 54, 400, 20));
  bar.indeterminate = false;
  bar.minValue = 0;
  bar.maxValue = 100;
  let cancelled = false;
  ObjC.registerSubclass({ name: 'HailItCancel', methods: { 'press:': { types: ['void', ['id']], implementation: () => { cancelled = true; } } } });
  const target = $.HailItCancel.alloc.init;
  const button = $.NSButton.buttonWithTitleTargetAction(cancel, target, 'press:');
  button.frame = $.NSMakeRect(330, 12, 90, 32);
  for (const view of [label, bar, button]) window.contentView.addSubview(view);
  window.center;
  window.makeKeyAndOrderFront(null);
  app.activateIgnoringOtherApps(true);
  app.finishLaunching;

  for (;;) {
    // Handles clicks for a moment, then looks at the file again.
    const event = app.nextEventMatchingMaskUntilDateInModeDequeue(
      $.NSEventMaskAny, $.NSDate.dateWithTimeIntervalSinceNow(0.3), $.NSDefaultRunLoopMode, true);
    if (!event.isNil()) app.sendEvent(event);
    if (cancelled) return;
    const state = ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(file, $.NSUTF8StringEncoding, null));
    if (state === undefined || state.trim() === 'done') return;
    bar.doubleValue = Number(state);
  }
}
