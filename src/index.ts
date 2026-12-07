import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { createServer, getServerPort, reddit, context, media, RichTextBuilder, 
  TaskResponse, Listing, Post } from '@devvit/web/server';
import { redis } from '@devvit/redis';
import { Image } from 'imagescript';
import { CmpStr } from 'cmpstr';
import * as chrono from 'chrono-node';
import type {
  OnCommentCreateRequest,
  TriggerResponse,
} from '@devvit/web/shared';

const crossviewSubName = "stereomancerapp_dev";
const parallelviewSubName = "h84fs78FSDh83fsH87sf7";
const anaglyphSubName = "s67gdi76dsgi7SDGfdsjH";

// const crossviewSubName = "s67gdi76dsgi7SDGfdsjH";
// const parallelviewSubName = "h84fs78FSDh83fsH87sf7";
// const anaglyphSubName = "stereomancerapp_dev";

//const processedRecordLifespanSeconds = 180 * 24 * 60 * 60; //TODO: long remember time in prod
const processedRecordLifespanSeconds = 2;
const optInOutRecordLifespanSeconds = 240; //remember forever in prod
const postCreationLimit = 2;
const postAgeMinimumHours = 24;
const selfTextBot = `*I'm an app. I exist to create a bridge between people with different viewing preferences and abilities. Message [KRA2008](https://reddit.com/user/KRA2008) if you have questions or comments about this app.*`

const app = new Hono();

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
});

app.post("/internal/scheduler/regular-interval-task-example", async (c) => {
  console.log("\r\n\r\n");
  console.log(`Handle event for cron example at ${new Date().toISOString()}!`);

  //TODO: remove this later
  var doCleanup = false;
  if(doCleanup) {
    console.log("cleaning up before run");
    var postsToClean = reddit.getNewPosts({
      subredditName: context.subredditName,
      limit: 1000
    });
    for await (var post of postsToClean) {
      if(post.authorName === context.appSlug) {
        await post.delete();
      } else {
        for await (var comment of post.comments) {
          if(comment.authorName === context.appSlug) {
            await comment.delete();
          }
        }
      }
    }
  }

  var otherSub1 = "";
  var otherSub2 = "";
  var isInAnaglyph = false;
  var currentSubreddit = await reddit.getCurrentSubreddit();
  if (currentSubreddit.name === crossviewSubName) {
    otherSub1 = parallelviewSubName
    otherSub2 = anaglyphSubName;
  } else if (currentSubreddit.name === parallelviewSubName) {
    otherSub1 = crossviewSubName;
    otherSub2 = anaglyphSubName;
  } else if (currentSubreddit.name === anaglyphSubName) {
    otherSub1 = crossviewSubName;
    otherSub2 = parallelviewSubName;
    isInAnaglyph = true;
  } else {
    throw new Error(`Unhandled subreddit: ${currentSubreddit.name}`);
  }

  var thisSubsTopPosts = await reddit.getNewPosts({ //TODO: switch to top later
    subredditName: context.subredditName,
    limit: 1000
  });

  var otherSub1NewPosts = await reddit.getNewPosts({
    subredditName: otherSub1,
    limit: 1000
  });

  var otherSub2NewPosts = await reddit.getNewPosts({
    subredditName: otherSub2,
    limit: 1000
  });

  var otherSub1TopPosts = await reddit.getNewPosts({ //TODO: switch to top later
    subredditName: otherSub1,
    limit: 1000
  });

  var otherSub2TopPosts = await reddit.getNewPosts({ //TODO: switch to top later
    subredditName: otherSub2,
    limit: 1000
  });

  await leavePermissionComments(thisSubsTopPosts, otherSub1NewPosts, otherSub1);
  await leavePermissionComments(thisSubsTopPosts, otherSub2NewPosts, otherSub2);

  await findAndConvertPermittedPosts(otherSub1, otherSub1TopPosts, true, isInAnaglyph);
  if (isInAnaglyph) {
    await findAndConvertPermittedPosts(otherSub2, otherSub2TopPosts, false, isInAnaglyph);
  }

  return c.json<TaskResponse>({ status: "ok" }, 200);
});

async function leavePermissionComments(candidatePosts: Listing<Post>, crossRefPosts1: Listing<Post>, crossRef1: string) {
  for await (var candidatePost of candidatePosts) {

    var permissionAlreadyRequested = false;
    for await (var comment of candidatePost.comments) {
      if (comment.authorName === context.appSlug) {
        //console.log("permission already requested for post: " + candidatePost.title);
        permissionAlreadyRequested = true;
        break;
      }
    }
    if (permissionAlreadyRequested) {
      //console.log("skipping post because permission already requested: " + candidatePost.title);
      continue;
    }

    if (await isPostAlreadyConverted(candidatePost, crossRefPosts1)) {
      //console.log("post already converted: " + sourcePost.title);
      continue;
    }

    var gallery = candidatePost.gallery;
    var compatibleItems = [];
    for (var galleryItem of gallery) {
      if (galleryItem.url.includes(".jpeg") ||
        galleryItem.url.includes(".jpg") ||
        galleryItem.url.includes(".png")) {
        compatibleItems.push(galleryItem);
        //console.log("compatible item found: " + galleryItem.url);
      }
    }
    if (compatibleItems.length === 0) {
      //console.log("no compatible items found for post: " + sourcePost.title);
      continue;
    }
    if (compatibleItems.length > 1) { //TODO: remove when added
      //console.log("Devvit doesn't allow gallery uploads yet: " + sourcePost.title);
      continue;
    }

    if (candidatePost.secureMedia !== undefined) {
      //console.log("skipping video post: " + sourcePost.title);
      continue;
    }

    var optedOutUser = await redis.hGet(candidatePost.authorName, "optOut");
    if(optedOutUser === "true") {
      console.log("skipping post due to opt-out: " + candidatePost.title);
      continue;
    }

    if (candidatePost.authorName === undefined ||
      candidatePost.authorName === context.appSlug) {
      continue;
    }

    if (candidatePost.score < 0.75) {
      //console.log("skipping post due to low score: " + candidatePost.title);
      continue;
    }

    if (Date.now() - candidatePost.createdAt.getTime() < postAgeMinimumHours * 60 * 60 * 1000) {
      //console.log("skipping post due to age: " + candidatePost.title);
      continue;
    }

    var processedRecord = await redis.hGet(candidatePost.id, "processed");
    if (processedRecord === "true") {
      //console.log("post already processed: " + candidatePost.title);
      continue;
    }

    //console.log("requesting permission: " + candidatePost.title);

    const permissionPrompt = "I would like to convert your post to share it with the people over on r/" + crossRef1 + ". Would you like to allow this? You can reply with the following options: \r\n\r\n" +
      "1. \"yes\" to allow conversion of this post only\r\n\r\n" +
      "2. \"yes all\" to allow conversion of this and all your future posts\r\n\r\n" +
      "3. \"opt out\" to opt out of all conversions and permission requests";

    await candidatePost.addComment({ text: permissionPrompt + "\r\n\r\n" + selfTextBot });
  }
}

async function isPostAlreadyConverted(targetPost: Post, crossRefPosts: Listing<Post>): Promise<boolean> {
  for await (var crossRefPost of crossRefPosts) {
      if (targetPost.authorName === crossRefPost.authorName) {
        var titleSimilarity = compareTitleSimilarity(targetPost.title, crossRefPost.title);
        if(titleSimilarity > 0.7) {
          var date1 = chrono.strict.parseDate(targetPost.title);
          var date2 = chrono.strict.parseDate(crossRefPost.title);
          if (date1 !== null && date2 !== null) {
            if (date1 === date2) {
              //console.log("post already converted based on dates in title: " + targetPost.title + ", " + crossRefPost.title + ", " + date1 + ", " + date2);
              return true;
            } else {
              //console.log("post not yet converted based on dates in title: " + targetPost.title + ", " + crossRefPost.title + ", " + date1 + ", " + date2);
            }
          } else {
            //console.log("post already converted: " + targetPost.title + ", " + crossRefPost.title + ", similarity: " + titleSimilarity);
            return true;
          }
        } else {
          //console.log("post not converted yet: " + targetPost.title + ", " + crossRefPost.title + ", similarity: " + titleSimilarity);
        }
      }
    }
  return false;
}

async function findAndConvertPermittedPosts(sourceSubName: string, sourcePosts: Listing<Post>, isCrossSource: boolean, isInAnaglyph: boolean):Promise<void> {
  console.log("finding and converting permitted posts from: " + sourceSubName);
  var processedCount = 0;
  var posts = await sourcePosts.all();
  var postsCount = posts.length;
  console.log("posts count: " + postsCount);
  for await (var sourcePost of sourcePosts) {
    console.log("checking post for permissions given: " + sourcePost.title);
    var singlePostPermissionGiven = false;
    for await (var comment of sourcePost.comments) {
      console.log("seeking permission requests for post: " + sourcePost.title);
      if (comment.authorName === context.appSlug) {
        for await (var reply of comment.replies) {
          console.log("seeking permission replies for post: " + sourcePost.title);
          if (reply.authorName === sourcePost.authorName) {
            if (reply.body.toLowerCase().includes("yes")) {
              singlePostPermissionGiven = true;
              console.log("processing post with permission: " + sourcePost.title);
            }
          }
        }
      }
    }
    console.log("checking for opt-in status for user: " + sourcePost.authorName);

    var optedInUser = await redis.hGet(sourcePost.authorName, "optIn");

    if(!singlePostPermissionGiven && optedInUser === "true") {
      console.log("skipping post because permission not given: " + sourcePost.title);
      continue;
    }
      
    var gallery = sourcePost.gallery;
    var compatibleItems = [];
    for (var galleryItem of gallery) {
      if (galleryItem.url.includes(".jpeg") || 
      galleryItem.url.includes(".jpg") ||
      galleryItem.url.includes(".png")) {
        compatibleItems.push(galleryItem);
        console.log("compatible item found: " + galleryItem.url);
      }
    }

    console.log("here 1");

    var assets = [];
    for (var galleryItem of compatibleItems) {
    console.log("here 2");
      var originalImage = await Image.decode(await (await fetch(galleryItem.url)).arrayBuffer());

      if (!isInAnaglyph) {
        console.log("here 3");
        var canvas = new Image(originalImage.width, originalImage.height);
        canvas.composite(originalImage, { x: -originalImage.width / 2, y: 0 });
        canvas.composite(originalImage, { x: originalImage.width / 2, y: 0 });
      } else {
        console.log("here 4");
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
      console.log("here 5");

      var pngBuffer = await canvas.encodePNG();
      var asset = await media.upload({
        url: 'data:image/png;base64,' + Buffer.from(pngBuffer).toString("base64"),
        type: "image"
      });
      console.log("asset uploaded for gallery item: " + galleryItem.url);
      assets.push(asset.mediaUrl);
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
      var conversionPost = await reddit.submitPost({
        subredditName: context.subredditName,
        title: sourcePost.title + " (converted from r/" + sourceSubName + ")",
        kind: "image",
        // @ts-expect-error multiple images supports array but only of one image right now, multiple later supposdely
        imageUrls: assets,
        // @ts-expect-error body text undocumented support
        text: bodyText,
      });
      console.log("post submitted: " + sourcePost.title);
      await reddit.submitComment({
        id: conversionPost.id,
        text: selfTextStart + selfTextEnd + selfTextBot
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("is being created asynchronously and should be updated in the subreddit soon.")) {
        throw error;
      } else {
        console.log("post submitted: " + sourcePost.title);
      }
    }

    await redis.hSet(sourcePost.id, {"processed": "true"});
    await redis.expire(sourcePost.id, processedRecordLifespanSeconds);

    console.log("post processed and marked as processed: " + sourcePost.title);
    processedCount++;
    if (processedCount >= postCreationLimit) {
      console.log("post creation limit reached: " + processedCount);
      break;
    }
  }
}

function compareTitleSimilarity(title1: string, title2: string): number {
  var punctuation = /\p{P}/gu;
  var cleanTitle1 = title1.replace('cross','').replace('parallel','').replace('(OC)','').replace(punctuation, '').toLowerCase();
  var cleanTitle2 = title2.replace('cross','').replace('parallel','').replace('(OC)','').replace(punctuation, '').toLowerCase();
  var cmp = CmpStr.create().setMetric( 'levenshtein' ); // lots of options for metric here - idk
  var result = cmp.test( cleanTitle1, cleanTitle2 );
  return result.match;
}

app.post('/internal/triggers/on-comment-create', async (c) => {
  const input = await c.req.json<OnCommentCreateRequest>();

  const comment = input.comment;
  //console.log("comment: " + comment?.body);

  var parentId = comment?.parentId;

  if (parentId !== undefined && parentId.startsWith("t1_")) {
    var parentComment = await reddit.getCommentById(parentId as `t1_${string}`);

    if (parentComment !== null &&
      parentComment.authorName === context.appSlug) {
      if(comment!.body.toLowerCase().includes("yes all")) {
        redis.hSet(input.author?.name!, {"optIn": "true"});
        redis.hSet(input.author?.name!, {"optOut": "false"});
        redis.expire(input.author?.name!, optInOutRecordLifespanSeconds);
        console.log("opt-in for all future posts: " + input.author?.name);
      } else if(comment!.body.toLowerCase().includes("opt out")) {
        redis.hSet(input.author?.name!, {"optOut": "true"});
        redis.hSet(input.author?.name!, {"optIn": "false"});
        redis.expire(input.author?.name!, optInOutRecordLifespanSeconds);
        console.log("opt-out for all future posts: " + input.author?.name);
      } else {
        console.log("comment is a reply to a permission request, but not a recognized command, ignoring");
      }
    }
  } else {
    console.log("comment is a reply to a post, ignoring");
    return c.json<TriggerResponse>({}, 200);
  }

  var dumbString = `t1_${comment?.parentId}`;
  console.log("comment parent id dumb string: " + dumbString);

  return c.json<TriggerResponse>({}, 200);
});