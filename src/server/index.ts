import { Context, Hono } from 'hono';
import { serve } from '@hono/node-server';
import { createServer, getServerPort, reddit, context, media, Listing, Post, GalleryMedia } from '@devvit/web/server';
import { redis } from '@devvit/redis';
import { Image } from 'imagescript';
import { CmpStr } from 'cmpstr';
import * as chrono from 'chrono-node';
import type { OnCommentCreateRequest, TriggerResponse } from '@devvit/web/shared';

const crossviewSubName = "stereomancerapp_dev";
const parallelviewSubName = "h84fs78FSDh83fsH87sf7";
const anaglyphSubName = "s67gdi76dsgi7SDGfdsjH";

// const crossviewSubName = "s67gdi76dsgi7SDGfdsjH";
// const parallelviewSubName = "h84fs78FSDh83fsH87sf7";
// const anaglyphSubName = "stereomancerapp_dev";

//const postAgeMinimumHours = 24; //revert to this in prod
const postAgeMinimumHours = 0;
//const processedRecordLifespanSeconds = 180 * 24 * 60 * 60; //TODO: long remember time in prod
const processedRecordLifespanSeconds = 240;
const optInOutRecordLifespanSeconds = 240; //remember forever in prod

const replyPostKey = "thisSubReplyPost";
const postCreationLimit = 2;
const permissionRequestLimit = 2;
const titleSimilarityThreshold = 0.7;
const selfTextBot = `*This is an app. It exists to create a bridge between people with different viewing preferences and abilities. Message [KRA2008](https://chat.reddit.com/user/t2_6cu67) if you have questions or comments about this app.*`
const replyPostTitle = "Comment \"yes\" in this post to allow StereomancerApp to create a conversion post in this subreddit for your account"
const replyPostBody = "The Reddit developer platform (Devvit) allows this app to create a post in this subreddit using your account on your behalf if you give it permission to do so. The post this app will create in this subreddit will be a conversion of the post of yours from another subreddit. This means YOU will receive all the upvotes and comments for the conversion post instead of this app. However, Devvit requires that you take a deliberate action in the subreddit in order to give an app the power to make the post for you in that subreddit. If you ended up at this post because of a comment where this app asked for your permission to convert your post, just comment \"yes\" on this post to allow conversion of your original post and the creation of a post in this subreddit with your account.\r\n\r\n" + selfTextBot

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const app = new Hono();

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
});

app.post("/internal/toggleFlairToWipe", async (c) => {
  console.log("\r\n\r\n");
  console.log("cleaning up");
  var postsToClean = reddit.getNewPosts({
    subredditName: context.subredditName,
    limit: 1000
  });
  var posts = await postsToClean.all();
  console.log("post count: " + posts.length);
  for await (var post of postsToClean) {
    if (post.authorName === context.appSlug &&
        !post.title.includes("spoiler")) {
      //console.log("found my post, deleting " + post.title)
      await post.delete();
    } else {
      //console.log("found your post, keeping " + post.title);
      //var comments = await (post.comments).all();
      //console.log("comment count: " + comments.length);
      for await (var comment of post.comments) {
        //console.log("comment author: " + comment.authorName + ", body: " + comment.body);
        if (comment.authorName === context.appSlug) {
          //console.log("found my comment, deleting " + comment.body)
          await comment.delete();
        } else {
          //console.log("found your comment, keeping " + comment.body);
        }
      }
    }
  }

  await redis.del("KRA2008");
  await redis.del("kra2008");
  await redis.del("stereomancerbot");
  await redis.del("StereomancerBot");

  await recreateTriggerPost();

  console.log("clean up complete");
  
  return ok(c);
});

app.post("/internal/toggleSpoilerToTest", async (c) => {
//app.post("/internal/scheduler/regular-interval-task-example", async (c) => {
  console.log("\r\n\r\n");

  var [otherSub1,otherSub2] = await getTheOtherSubs();
  var isInAnaglyph = context.subredditName === anaglyphSubName;

  var thisSubsTopPosts = reddit.getNewPosts({ //TODO: switch to top later
    subredditName: context.subredditName,
    limit: 1000
  });

  var otherSub1TopPosts = reddit.getNewPosts({ //TODO: switch to top later
    subredditName: otherSub1,
    limit: 1000
  });

  var otherSub2TopPosts = reddit.getNewPosts({ //TODO: switch to top later
    subredditName: otherSub2,
    limit: 1000
  });

  await findOrCreateReplyPostInThisSub();
  
  await askForPermission(thisSubsTopPosts, otherSub1);
  await askForPermission(thisSubsTopPosts, otherSub2);

  await findAndConvertPermittedPosts(otherSub1, otherSub1TopPosts, true, isInAnaglyph);
  if (isInAnaglyph) {
    await findAndConvertPermittedPosts(otherSub2, otherSub2TopPosts, false, isInAnaglyph);
  }

  //TODO: remove this when done testing
  await recreateTriggerPost();

  console.log("run complete");

  return ok(c);
});

async function findOrCreateReplyPostInThisSub(): Promise<void> {
  var thisSubReplyId = await redis.hGet(replyPostKey,"id");
  console.log("stored reply id in " + context.subredditName + ": " + thisSubReplyId);
  if(thisSubReplyId !== undefined) {
    var replyPost = await reddit.getPostById(thisSubReplyId as `t3_{string}`);
    if (replyPost !== undefined &&
      replyPost.authorName === context.appSlug) { //aka author is not "[deleted]"
      //console.log("post found in " + context.subredditName + " while seeking reply post: " + JSON.stringify(replyPost));
      return;
    } else {
      console.log("post in redis but not on Reddit, cleaning up");
      await redis.del(replyPostKey);
    }
  }
  console.log("no reply post here (" + context.subredditName + "). creating one.");
  // var postId = await reddit.submitPost({
  //   subredditName: context.subredditName,
  //   title: replyPostTitle,
  //   text: replyPostBody
  // });

  var postId = await reddit.submitCustomPost({
    subredditName: context.subredditName,
    title: replyPostTitle,
    entry:"default"
  });

  await redis.hSet(replyPostKey,{id:postId.id});
}

async function findReplyPostInOtherSub(otherSub: string): Promise<string> {
  var otherSubReplyPosts = reddit.searchPosts({
    subredditName:otherSub,
    query:"author:" + context.appSlug + " self:yes title:\"" + replyPostTitle + "\""
  });
  var replyPostPermalink = "";
  for await (var appPost of otherSubReplyPosts) {
    console.log("post found while seeking reply post in " + otherSub + ": " + appPost.title);
    if (compareTitleSimilarity(appPost.title, replyPostTitle) > titleSimilarityThreshold) {
      replyPostPermalink = appPost.permalink;
      console.log("found a reply post in " + otherSub + ", using it.");
      break;
    }
  }
  if (replyPostPermalink === "") {
    console.log("couldn't find the reply post in " + otherSub + ". wait for it to be created on the next run or fix it.");
    return "";
  }

  return replyPostPermalink;
}

async function askForPermission(candidatePosts: Listing<Post>, crossRefSubName: string) {
  var replyPostPermalink = await findReplyPostInOtherSub(crossRefSubName);
  
  console.log("making permission requests for: " + context.subredditName + " against " + crossRefSubName);
  var permissionRequestCount = 0;
  for await (var candidatePost of candidatePosts) {

    if (!await isPostValidForConversion(candidatePost)) {
      continue;
    }

    var permissionAlreadyRequested = false;
    var actuallyFoundAComment = false;
    for await (var comment of candidatePost.comments) {
      actuallyFoundAComment = true;
      if (comment.authorName === context.appSlug &&
          comment.body.includes(crossRefSubName)) {
        //console.log("permission already requested for post: " + candidatePost.title);
        permissionAlreadyRequested = true;
        break;
      }
    }
    if (permissionAlreadyRequested) {
      //console.log("skipping post because permission already requested: " + candidatePost.title);
      continue;
    }
    if (!actuallyFoundAComment && candidatePost.numberOfComments > 0) {
      console.log("fetched no comments despite post having comments, sometimes Reddit is weird, skipping post: " + candidatePost.title);
      continue;
    }

    var userOptOut = await redis.hGet(candidatePost.authorName, "optOut");
    if (userOptOut !== null) {
      if (userOptOut === "true") {
        console.log("skipping post due to opt-out: " + candidatePost.title);
        continue;
      }
    }

    console.log("requesting permission: " + candidatePost.title);

    const permissionPrompt = "This app can convert your post to share it with the people over on r/" + crossRefSubName + ". Would you like to allow this? Here are some options: \r\n\r\n" +
      (replyPostPermalink !== "" ? "1. Go to [this post](" + replyPostPermalink + ") and comment \"yes\" for the conversion to be made and posted with your account (so you get the upvotes and comments). Sorry, but at the moment the Reddit developer platform (Devvit) requires one comment in the destination subreddit for every individual conversion in order for it to be made with your account.\r\n\r\n" : "") + 
      "1. Reply \"yes\" to this comment to allow conversion of this post only, posted with this app's account.\r\n\r\n" +
      "1. Reply \"yes all\" to this comment to allow conversion of this and all your future posts, posted with this app's account, and end these permission requests.\r\n\r\n" +
      "1. Reply \"opt out\" to opt out of all conversions and permission requests.\r\n\r\n" +
      "1. If you don't reply at all nothing will happen, and any other reply may or may not be seen by this app's developer, so please message [KRA2008](https://chat.reddit.com/user/t2_6cu67) instead.\r\n\r\n" +
      "\r\nAnyone else can also reply here with \"yes all\" or \"opt out\" to opt in or out of conversions on their own posts as well (posted with this app's account).";

    await withRateLimitRetry(async () => candidatePost.addComment({ text: permissionPrompt + "\r\n\r\n" + selfTextBot }));
    
    permissionRequestCount++;
    if (permissionRequestCount >= permissionRequestLimit) {
      return;
    }
  }
}

async function findAndConvertPermittedPosts(sourceSubName: string, sourcePosts: Listing<Post>, isCrossSource: boolean, isInAnaglyph: boolean):Promise<void> {
  console.log("finding and converting permitted posts from: " + sourceSubName);
  var processedCount = 0;
  var posts = await sourcePosts.all();
  var postsCount = posts.length;
  
  console.log("posts count: " + postsCount);
  for await (var sourcePost of sourcePosts) {

    if (!await isPostValidForConversion(sourcePost)) {
      continue;
    }

    //console.log("checking post for permissions given: " + sourcePost.title);
    var hasPermission = false;
    for await (var comment of sourcePost.comments) {
      //console.log("seeking permission requests for post: " + sourcePost.title);
      if (comment.authorName === context.appSlug &&
        comment.body.includes(context.subredditName)) {
        for await (var reply of comment.replies) {
          //console.log("seeking permission replies for post: " + sourcePost.title);
          if (reply.authorName === sourcePost.authorName) {
            //console.log("found a reply from OP: " + reply.body);
            if (reply.body.toLowerCase().includes("yes")) {
              hasPermission = true;
              console.log("processing post with individual permission: " + sourcePost.title);
            } else {
              console.log("permission request yielded a non-conforming reply from OP: " + reply.body);
            }
          }

          //anybody who wants to opt in or out here can do so
          if (reply.body.toLowerCase().includes("yes all")) {
            redis.hSet(reply.authorName, {"optIn": "true"});
            redis.hSet(reply.authorName, {"optOut": "false"});
            redis.expire(reply.authorName, optInOutRecordLifespanSeconds);
            console.log("opt-in for all future posts: " + reply.authorName);
          } else if (reply.body.toLowerCase().includes("opt out")) {
            redis.hSet(reply.authorName, {"optOut": "true"});
            redis.hSet(reply.authorName, {"optIn": "false"});
            redis.expire(reply.authorName, optInOutRecordLifespanSeconds);
            console.log("opt-out for all future posts: " + reply.authorName);
          }
        }
      } else {
        //console.log("skipping comment because not from app: " + comment.body);
      }
    }
    //console.log("checking for opt-in status for user: " + sourcePost.authorName);

    var isUserOptedIn = await redis.hGet(sourcePost.authorName, "optIn");
    if (isUserOptedIn === "true") {
      console.log("user opted in: " + isUserOptedIn);
      hasPermission = hasPermission || isUserOptedIn === "true";
    }

    if(!hasPermission) {
      continue;
    }

    var compatibleItems = await getCompatibleGalleryItems(sourcePost.gallery);

    var assets: string[] = [];
    for await (var galleryItem of compatibleItems) {
      assets.push(await downloadConvertAndUploadImage(galleryItem.url, isCrossSource, isInAnaglyph));
      //console.log("asset uploaded for gallery item: " + galleryItem.url);
    }

    console.log("asset(s) uploaded");

    // var richText = new RichTextBuilder()
    // .paragraph((p) => {
    //   p.text({ text:"naked text line"});
    // })
    // .paragraph((p) => {
    //   p.image({
    //     mediaUrl: asset.mediaUrl,
    //     caption: "converted image 1"
    //   })
    // })
    // .paragraph((p) => {
    //   p.image({
    //     mediaUrl: asset.mediaUrl,
    //     caption: "converted image 2"
    //   })
    // });

    var selfTextStart = `This is a conversion of [this original post](${sourcePost.permalink}) from r/${sourceSubName} by [${sourcePost.authorName}](https://reddit.com/user/${sourcePost.authorName}). `
    var selfTextEnd = `Visit [the original post](${sourcePost.permalink}) for more information or to leave enthusiastic comments for the original poster.\r\n\r\n`
    
    var quotedText = "";
    if(sourcePost.body !== undefined && sourcePost.body.length > 0) {
      quotedText = `they said:\r\n>${sourcePost.body}\r\n\r\n`;
    }
    var bodyText = selfTextStart + quotedText + selfTextEnd + selfTextBot;

    try {
      await withRateLimitRetry(async () => 
        await reddit.submitPost({
          subredditName: context.subredditName,
          title: sourcePost.title + " (converted from r/" + sourceSubName + ")",
          kind: "image",
          // @ts-expect-error multiple images supports array but only of one image right now, multiple later supposedly
          imageUrls: assets,
          // @ts-expect-error not clear why error here - body text undocumented support?
          text: bodyText,
        }));
      console.log("post submitted: " + sourcePost.title);
    } catch (error: any) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("is being created asynchronously and should be updated in the subreddit soon.")) {
        console.log("post submitted: " + sourcePost.title);
      } else {
        console.log("error during submit of " + sourcePost.title + ": " + error.message);
        console.log("asset count: " + assets.length);
        console.log("proceeding with other posts");
        continue;
      }
    }

    await redis.hSet(sourcePost.id, {"processed": "true", "processedDate": new Date().toISOString()});
    await redis.expire(sourcePost.id, processedRecordLifespanSeconds);

    console.log("post processed and marked as processed: " + sourcePost.title);
    processedCount++;
    if (processedCount >= postCreationLimit) {
      console.log("post creation limit reached: " + processedCount);
      break;
    }
  }
}

async function doesPostHaveDuplicatesByTitle(targetPost: Post, crossRefPosts: Listing<Post>): Promise<boolean> {
  //console.log("checking for duplicates of: " + targetPost.title);
  for await (var crossRefPost of crossRefPosts) {
    //console.log("checking against: " + crossRefPost.title);
    var titleSimilarity = compareTitleSimilarity(targetPost.title, crossRefPost.title);
    if(titleSimilarity > titleSimilarityThreshold) {
      var date1 = chrono.strict.parseDate(targetPost.title);
      var date2 = chrono.strict.parseDate(crossRefPost.title);
      if (date1 !== null && date2 !== null) {
        if (date1 === date2) {
          //console.log("post matches on title date: " + targetPost.title + ", " + crossRefPost.title + ", " + date1 + ", " + date2);
          return true;
        } else {
          //console.log("post does not match on title date: " + targetPost.title + ", " + crossRefPost.title + ", " + date1 + ", " + date2);
        }
      } else {
        //console.log("post matches on title: " + targetPost.title + ", " + crossRefPost.title + ", similarity: " + titleSimilarity);
        return true;
      }
    } else {
      //console.log("post does not match on title: " + targetPost.title + ", " + crossRefPost.title + ", similarity: " + titleSimilarity);
    }
  }
  return false;
}

async function downloadImage(url:string): Promise<Image> {
  return await Image.decode(await (await fetch(url)).arrayBuffer());
}

async function downloadConvertAndUploadImage(url: string, isCrossSource: boolean, isToAnaglyph: boolean): Promise<string> {
  var originalImage = await downloadImage(url);

  if (!isToAnaglyph) {
    var canvas = new Image(originalImage.width, originalImage.height);
    canvas.composite(originalImage, { x: -originalImage.width / 2, y: 0 });
    canvas.composite(originalImage, { x: originalImage.width / 2, y: 0 });
  } else {
    var canvas = new Image(originalImage.width / 2, originalImage.height);
    var redChannel = originalImage.clone().colorMatrix([
          0.4561,   0.500484,    0.176381, 0, 0,
      -0.0400822, -0.0378246,  -0.0157589, 0, 0,
      -0.0152161, -0.0205971, -0.00546856, 0, 0,
                0,          0,           0, 1, 0
    ]);
    var cyanChannel = originalImage.clone().colorMatrix([
      -0.0434706, -0.0879388, -0.00155529, 0, 0,
        0.378476,    0.73364,  -0.0184503, 0, 0,
      -0.0721527,  -0.112961,      1.2264, 0, 0,
                0,          0,           0, 1, 0
    ]);
    if (isCrossSource) {
      canvas.composite(cyanChannel, { x: 0, y: 0, mode: "add" });
      canvas.composite(redChannel, { x: -originalImage.width / 2, y: 0, mode: "add" });
    } else {
      canvas.composite(redChannel, { x: 0, y: 0, mode: "add" });
      canvas.composite(cyanChannel, { x: -originalImage.width / 2, y: 0, mode: "add"  });
    }
  }

  return await uploadImage(canvas);
}

async function uploadImage(image:Image): Promise<string> {
  var pngBuffer = await image.encodePNG();
  var asset = await media.upload({
    url: 'data:image/png;base64,' + Buffer.from(pngBuffer).toString("base64"),
    type: "image"
  });

  return asset.mediaUrl;
}

async function withRateLimitRetry<T>(fn: () => Promise<T>, retries = 3): Promise<T> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (error: any) {
      if (error?.code === 8 && attempt < retries) {
        console.log("resource exhaustion caught, trying again");
        const match = String(error?.details || error?.message).match(/TimeString="(\d+)\s*seconds?"/i);
        const waitMs = match ? Number(match[1]) * 1000 : 5000;
        await sleep(waitMs + 500);
        continue;
      }
      throw error;
    }
  }
  throw new Error('Max retries exceeded');
}

function compareTitleSimilarity(title1: string, title2: string): number {
  var punctuation = /\p{P}/gu;
  var cleanTitle1 = title1.replace('cross','').replace('parallel','').replace('(OC)','').replace(punctuation, '').toLowerCase();
  var cleanTitle2 = title2.replace('cross','').replace('parallel','').replace('(OC)','').replace(punctuation, '').toLowerCase();
  var cmp = CmpStr.create().setMetric( 'levenshtein' ); // lots of options for metric here - idk
  var result = cmp.test( cleanTitle1, cleanTitle2 );
  return result.match;
}

async function recreateTriggerPost(): Promise<void> {
  var postsToClean = reddit.getNewPosts({
    subredditName: context.subredditName,
    limit: 1000
  });
  for await (var post of postsToClean) {
    if (post.title === "trigger") {
      await post.delete();
    }
  }
  await reddit.submitPost({
    subredditName: context.subredditName,
    title: "trigger",
    text: "trigger",
  });
}

async function isPostValidForConversion(post: Post): Promise<boolean> {
  var compatibleItems = await getCompatibleGalleryItems(post.gallery);
    if (compatibleItems.length === 0) {
      //console.log("no compatible items found for post: " + post.title);
      return false;
    }
    if (compatibleItems.length > 1) { //TODO: remove when added
      //console.log("Devvit doesn't allow gallery uploads yet: " + post.title);
      return false;
    }

    if (post.secureMedia !== undefined) {
      //console.log("skipping video post: " + post.title);
      return false;
    }

    if (post.authorName === undefined ||
      post.authorName === context.appSlug) {
      return false;
    }

    if (post.score < 0.75) {
      //console.log("skipping post due to low score: " + post.title);
      return false;
    }

    if (Date.now() - post.createdAt.getTime() < postAgeMinimumHours * 60 * 60 * 1000) {
      //console.log("skipping post due to age: " + post.title);
      return false;
    }

    var wasProcessed = await redis.hGet(post.id, "processed");
    if (wasProcessed === "true") {
      //console.log("post already processed: " + post.title);
      return false;
    }

    var otherPostsByAuthorInSub = reddit.searchPosts({
      subredditName:context.subredditName,
      query: 'author:' + post.authorName
    });
    if (await doesPostHaveDuplicatesByTitle(post, otherPostsByAuthorInSub)) {
      //console.log("post already converted by OP: " + post.title);
      return false;
    }

    return true;
}

async function getCompatibleGalleryItems(gallery: GalleryMedia[]): Promise<GalleryMedia[]> {    
  var compatibleItems: GalleryMedia[] = [];
  for await (var galleryItem of gallery) {
    if (galleryItem.url.includes(".jpeg") || 
        galleryItem.url.includes(".jpg") ||
        galleryItem.url.includes(".png")) {
      compatibleItems.push(galleryItem);
      //console.log("compatible item found: " + galleryItem.url);
    }
  }
  return compatibleItems;
}

async function getTheOtherSubs(): Promise<[string,string]> {
  var currentSubreddit = await reddit.getCurrentSubreddit();
  if (currentSubreddit.name === crossviewSubName) {
    return [parallelviewSubName,anaglyphSubName];
  } else if (currentSubreddit.name === parallelviewSubName) {
    return [crossviewSubName,anaglyphSubName];
  } else if (currentSubreddit.name === anaglyphSubName) {
    return [crossviewSubName,parallelviewSubName];
  } else {
    throw new Error(`Unhandled subreddit: ${currentSubreddit.name}`);
  }
}

app.post('/api/permission', async (c) => {
  var currentUser = await reddit.getCurrentUser();
  console.log("current user: " + JSON.stringify(currentUser));
  var [otherSub1,otherSub2] = await getTheOtherSubs();

  var sub1PostsByCommenter = reddit.searchPosts({
    subredditName:otherSub1,
    query:"author:" + currentUser?.username
  });
  await findAndConvertPostsByUserAsUser(otherSub1, sub1PostsByCommenter);

  if (context.subredditName == anaglyphSubName) {
    var sub2PostsByCommenter = reddit.searchPosts({
      subredditName:otherSub2,
      query:"author:" + currentUser?.username
    });
    await findAndConvertPostsByUserAsUser(otherSub2, sub2PostsByCommenter);
  }

  return ok(c);
});

app.post('/internal/on-comment-create', async (c) => {
  console.log("\r\n\r\n")
  const input = await c.req.json<OnCommentCreateRequest>();
  const commentV2 = input.comment;

  console.log("comment received");

  var commentPost = await reddit.getPostById(input!.post?.id! as `t3_${string}`);
  var comment = await reddit.getCommentById(commentV2!.id as `t1_${string}`);

  if (commentPost.authorName === context.appSlug) {
    console.log("comment author matches");
    if (compareTitleSimilarity(commentPost.title, replyPostTitle) > titleSimilarityThreshold) {
      console.log("post title matches");
      if (comment.body.toLowerCase().includes('yes')) {
        console.log("body matches");

        var [otherSub1,otherSub2] = await getTheOtherSubs();
        var sub1PostsByCommenter = reddit.searchPosts({
          subredditName:otherSub1,
          query:"author:" + comment.authorName
        });
        var sub2PostsByCommenter = reddit.searchPosts({
          subredditName:otherSub2,
          query:"author:" + comment.authorName
        });

        await findAndConvertPostsByUserAsUser(otherSub1, sub1PostsByCommenter);
        await findAndConvertPostsByUserAsUser(otherSub2, sub2PostsByCommenter);
      }
    }
  }

  if (commentV2?.body.toLowerCase().includes("!swap")) {
      console.log("swap command received");
    if (!await isPostValidForConversion(commentPost)) {
      await comment.reply({text:"This doesn't look like something this app can convert. Sorry.\r\n\r\n" + selfTextBot});
      return ok(c);
    }

    var compatibleItems = await getCompatibleGalleryItems(commentPost.gallery);
    console.log("about to try the conversion");
    var swappedImage = await downloadConvertAndUploadImage(compatibleItems.at(0)?.url!,context.subredditName===crossviewSubName,false);
    await comment.reply({text:"Here's your swap: " + swappedImage + "\r\n\r\n" + selfTextBot});
  }

  if (commentV2?.body.toLowerCase().includes("!align")) {
    console.log("align command received");
    if (!await isPostValidForConversion(commentPost)) {
      await comment.reply({text:"This doesn't look like something this app can align. Sorry.\r\n\r\n" + selfTextBot});
      return ok(c);
    }

    var compatibleItems = await getCompatibleGalleryItems(commentPost.gallery);
    console.log("about to try to align");
    var unaligned = await downloadImage(compatibleItems.at(0)?.url!);
    
  }

  return ok(c);
});

async function findAndConvertPostsByUserAsUser(otherSubName:string, posts:Listing<Post>) {
  console.log("converting posts by user as user");
  for await (var postToConvert of posts) {
    if (!await isPostValidForConversion(postToConvert)) {
      //console.log("post not suitable for conversion: " + postToConvert.title);
      continue;
    }
    console.log("found suitable post: " + postToConvert.title);
    var compatibleItems = await getCompatibleGalleryItems(postToConvert.gallery);
    var assets: string[] = [];
    for await (var galleryItem of compatibleItems) {
      assets.push(await downloadConvertAndUploadImage(galleryItem.url, otherSubName === crossviewSubName, context.subredditName === anaglyphSubName));
      //console.log("asset uploaded for gallery item: " + galleryItem.url);
    }
    try {
      await withRateLimitRetry(async () => 
        // await reddit.submitCustomPost({
        //   runAs:"USER",
        //   subredditName: context.subredditName,
        //   title: postToConvert.title,
        //   entry:"default",
        //   userGeneratedContent: {
        //     // @ts-expect-error not clear why needed - body text undocumented support?
        //     text: postToConvert.body,
        //     imageUrls: assets,
        //   }
        // })
        await reddit.submitPost({
          runAs:"USER",
          subredditName: context.subredditName,
          title: postToConvert.title,
          kind: "image",
          imageUrls: assets,
          // @ts-expect-error not clear why needed - body text undocumented support?
          text: postToConvert.body
        })
      );
    } catch (error: any) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("is being created asynchronously and should be updated in the subreddit soon.")) {
        console.log("post submitted as user: " + postToConvert.title);
      } else {
        console.log("error during submit as user of " + postToConvert.title + ": " + error.message);
        continue;
      }
    }
  }
}

function ok(c:Context) {
  return c.json<TriggerResponse>({}, 200);
}

app.post("/internal/onAppInstall", async (c) => {
  console.log("\r\n\r\napp installed!")
  return ok(c);
});

app.post("/internal/onAppUpgrade", async (c) => {
  console.log("\r\n\r\napp upgraded!")
  return ok(c);
});


app.post('/api/whatever', async (c) => {
  console.log("\r\n\r\ncustom post thing fired")
  return ok(c);
});