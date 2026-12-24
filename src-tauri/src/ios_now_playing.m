#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <MediaPlayer/MediaPlayer.h>
#import <UIKit/UIKit.h>

extern void ipx_now_playing_remote(int command, double milliseconds);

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
    // Configure before WebKit opens a track. It manages activation itself.
    AVAudioSession *session = AVAudioSession.sharedInstance;
    if (![session.category isEqualToString:AVAudioSessionCategoryPlayback]) {
        [session setCategory:AVAudioSessionCategoryPlayback error:NULL];
    }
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
    center.changePlaybackPositionCommand.enabled = YES;
    [center.changePlaybackPositionCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event) {
        if (![event isKindOfClass:[MPChangePlaybackPositionCommandEvent class]]) return MPRemoteCommandHandlerStatusCommandFailed;
        double time = ((MPChangePlaybackPositionCommandEvent *)event).positionTime;
        ipx_now_playing_remote(6, time * 1000);
        return MPRemoteCommandHandlerStatusSuccess;
    }];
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
        static dispatch_once_t once;
        dispatch_once(&once, ^{ setupControls(); });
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
            MPNowPlayingInfoPropertyElapsedPlaybackTime: s[@"position"],
            MPNowPlayingInfoPropertyDefaultPlaybackRate: s[@"rate"],
            MPNowPlayingInfoPropertyPlaybackRate: [s[@"playing"] boolValue] ? s[@"rate"] : @0,
        } mutableCopy];
        if ([s[@"duration"] doubleValue] > 0) info[MPMediaItemPropertyPlaybackDuration] = s[@"duration"];
        if (artwork) info[MPMediaItemPropertyArtwork] = artwork;
        // Paused is a real state (rate zero): do not clear metadata or output silent audio.
        [MPNowPlayingInfoCenter defaultCenter].nowPlayingInfo = info;
    });
}
