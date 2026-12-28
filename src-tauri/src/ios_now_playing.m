#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <MediaPlayer/MediaPlayer.h>
#import <UIKit/UIKit.h>

extern void ipx_now_playing_remote(int command, double milliseconds);
static void setupControls(void);
static void preferTrackControls(void);
// Cargo also links a standalone library before the app's Swift target exists.
@protocol IPXPauseSync
+ (void)syncTitle:(NSString *)title artist:(NSString *)artist paused:(BOOL)paused;
@end

void ipx_share_update(const char *path) {
    NSURL *url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:path]];
    dispatch_async(dispatch_get_main_queue(), ^{
        for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
            if (scene.activationState != UISceneActivationStateForegroundActive ||
                ![scene isKindOfClass:UIWindowScene.class]) continue;
            for (UIWindow *window in ((UIWindowScene *)scene).windows) {
                if (!window.isKeyWindow || !window.rootViewController) continue;
                UIViewController *host = window.rootViewController;
                while (host.presentedViewController) host = host.presentedViewController;
                UIActivityViewController *sheet = [[UIActivityViewController alloc]
                    initWithActivityItems:@[url] applicationActivities:nil];
                sheet.popoverPresentationController.sourceView = host.view;
                sheet.popoverPresentationController.sourceRect = CGRectMake(
                    CGRectGetMidX(host.view.bounds), CGRectGetMidY(host.view.bounds), 1, 1);
                [host presentViewController:sheet animated:YES completion:nil];
                return;
            }
        }
    });
}

void ipx_tap_haptic(void) {
    dispatch_async(dispatch_get_main_queue(), ^{
        UIApplication *app = UIApplication.sharedApplication;
        if (app.applicationState != UIApplicationStateActive ||
            UIDevice.currentDevice.userInterfaceIdiom != UIUserInterfaceIdiomPhone) return;
        static UISelectionFeedbackGenerator *feedback;
        if (!feedback) feedback = [[UISelectionFeedbackGenerator alloc] init];
        [feedback selectionChanged];
    });
}

void ipx_prepare_audio_session(void) {
    static dispatch_once_t cleanup;
    dispatch_once(&cleanup, ^{
        Class<IPXPauseSync> bridge = NSClassFromString(@"IPXPauseBridge");
        [bridge syncTitle:@"" artist:@"" paused:NO];
    });
    // Configure at launch, but don't interrupt another app until playback starts.
    AVAudioSession *session = AVAudioSession.sharedInstance;
    if (![session.category isEqualToString:AVAudioSessionCategoryPlayback]) {
        [session setCategory:AVAudioSessionCategoryPlayback error:NULL];
    }
    static dispatch_once_t controls;
    dispatch_once(&controls, ^{ setupControls(); });
    preferTrackControls();
}

static void bindControl(MPRemoteCommand *command, int action) {
    command.enabled = YES;
    [command addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        ipx_now_playing_remote(action, 0);
        return MPRemoteCommandHandlerStatusSuccess;
    }];
}

static void setupControls(void) {
    MPRemoteCommandCenter *center = [MPRemoteCommandCenter sharedCommandCenter];
    bindControl(center.playCommand, 1);
    bindControl(center.pauseCommand, 2);
    bindControl(center.togglePlayPauseCommand, 3);
    bindControl(center.nextTrackCommand, 4);
    bindControl(center.previousTrackCommand, 5);
    [NSNotificationCenter.defaultCenter addObserverForName:@"INTERPLAYPauseCardAction"
        object:nil queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *note) {
            if ([note.object isEqual:@"play"]) ipx_now_playing_remote(1, 0);
            if ([note.object isEqual:@"next"]) ipx_now_playing_remote(4, 0);
            if ([note.object isEqual:@"prev"]) ipx_now_playing_remote(5, 0);
        }];
    center.changePlaybackPositionCommand.enabled = YES;
    [center.changePlaybackPositionCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        if (![event isKindOfClass:[MPChangePlaybackPositionCommandEvent class]]) return MPRemoteCommandHandlerStatusCommandFailed;
        double time = ((MPChangePlaybackPositionCommandEvent *)event).positionTime;
        ipx_now_playing_remote(6, time * 1000);
        return MPRemoteCommandHandlerStatusSuccess;
    }];
}

static void preferTrackControls(void) {
    // WebKit can enable interval commands when a new source becomes seekable.
    // Retain direct scrubbing through changePlaybackPositionCommand.
    MPRemoteCommandCenter *center = MPRemoteCommandCenter.sharedCommandCenter;
    center.skipBackwardCommand.enabled = NO;
    center.skipForwardCommand.enabled = NO;
    center.seekBackwardCommand.enabled = NO;
    center.seekForwardCommand.enabled = NO;
    center.previousTrackCommand.enabled = YES;
    center.nextTrackCommand.enabled = YES;
}

void ipx_now_playing_update(const char *text) {
    NSString *json = text ? [NSString stringWithUTF8String:text] : nil;
    if (!json) return;
    dispatch_async(dispatch_get_main_queue(), ^{
        id data = [NSJSONSerialization JSONObjectWithData:[json dataUsingEncoding:NSUTF8StringEncoding] options:0 error:NULL];
        if (![data isKindOfClass:[NSDictionary class]]) return;
        NSDictionary *s = data;
        if (![s[@"title"] isKindOfClass:[NSString class]] || ![s[@"artist"] isKindOfClass:[NSString class]] ||
            ![s[@"key"] isKindOfClass:[NSString class]] || ![s[@"order"] isKindOfClass:[NSNumber class]] ||
            ![s[@"playing"] isKindOfClass:[NSNumber class]] || ![s[@"rate"] isKindOfClass:[NSNumber class]] ||
            ![s[@"position"] isKindOfClass:[NSNumber class]] || ![s[@"duration"] isKindOfClass:[NSNumber class]]) return;
        static double lastOrder = 0;
        const double order = [s[@"order"] doubleValue];
        if (order <= lastOrder) return;
        lastOrder = order;
        // WebKit owns audio activation. Re-activating a separate host audio
        // session after the playing event can interrupt the WebView's output.
        static NSString *lastKey;
        static MPMediaItemArtwork *artwork;
        if (![lastKey isEqualToString:s[@"key"]]) {
            lastKey = [s[@"key"] copy];
            artwork = nil;
        }
        if (!artwork && [s[@"artwork"] isKindOfClass:[NSString class]]) {
            NSData *bytes = [[NSData alloc] initWithBase64EncodedString:s[@"artwork"] options:0];
            UIImage *image = bytes.length ? [UIImage imageWithData:bytes] : nil;
            if (image && image.size.width > 0 && image.size.height > 0) {
                artwork = [[MPMediaItemArtwork alloc] initWithBoundsSize:image.size requestHandler:^UIImage *(CGSize request) {
                    return image;
                }];
            }
        }
        NSMutableDictionary *info = [@{
            MPMediaItemPropertyTitle: s[@"title"],
            MPMediaItemPropertyArtist: s[@"artist"],
            MPNowPlayingInfoPropertyExternalContentIdentifier: s[@"key"],
            MPNowPlayingInfoPropertyMediaType: @(MPNowPlayingInfoMediaTypeAudio),
            MPNowPlayingInfoPropertyElapsedPlaybackTime: s[@"position"],
            MPNowPlayingInfoPropertyDefaultPlaybackRate: s[@"rate"],
            MPNowPlayingInfoPropertyPlaybackRate: [s[@"playing"] boolValue] ? s[@"rate"] : @0,
        } mutableCopy];
        if ([s[@"duration"] doubleValue] > 0) info[MPMediaItemPropertyPlaybackDuration] = s[@"duration"];
        NSInteger count = [s[@"queueCount"] integerValue], index = [s[@"queueIndex"] integerValue];
        if (index >= 0 && index < count) {
            info[MPNowPlayingInfoPropertyPlaybackQueueCount] = @(count);
            info[MPNowPlayingInfoPropertyPlaybackQueueIndex] = @(index);
        }
        if (artwork) info[MPMediaItemPropertyArtwork] = artwork;
        // Paused is a real state (rate zero): do not clear metadata or output silent audio.
        [MPNowPlayingInfoCenter defaultCenter].nowPlayingInfo = info;
        preferTrackControls();
        // The system Now Playing card is the only player. Never create a
        // second ActivityKit pause card on the lock screen/Dynamic Island.
    });
}
