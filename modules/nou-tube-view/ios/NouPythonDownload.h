#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Returns NO to cancel the download.
typedef BOOL (^NouDownloadProgressHandler)(double progress, NSString *line);
/// Converts an MPEG-TS file to MP4. Returns what went wrong, or nil.
typedef NSString *_Nullable (^NouRemuxHandler)(NSString *source, NSString *destination);

@interface NouPythonDownload : NSObject
/// JSON of the video's title and formats.
+ (nullable NSString *)listFormats:(NSString *)url
                             proxy:(nullable NSString *)proxy
                             error:(NSError **)error NS_SWIFT_NAME(listFormats(url:proxy:));

/// The path of the saved file.
+ (nullable NSString *)downloadURL:(NSString *)url
                          formatId:(NSString *)formatId
                         directory:(NSString *)directory
                             proxy:(nullable NSString *)proxy
                          progress:(NouDownloadProgressHandler)progress
                             remux:(NouRemuxHandler)remux
                             error:(NSError **)error
    NS_SWIFT_NAME(download(url:formatId:directory:proxy:progress:remux:));
@end

NS_ASSUME_NONNULL_END
