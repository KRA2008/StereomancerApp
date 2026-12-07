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

const postCreationLimit = 2;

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
  console.log("cleaning up before run");
  var posts = reddit.getNewPosts({
    subredditName: context.subredditName,
    limit: 1000
  });
  for await (var post of posts) {
    if(post.authorName === context.appSlug) {
      await post.delete();
    }
  }

  var sourceSubName1 = "";
  var sourceSubName2 = "";
  var destinationSubName = "";
  var isSwap = true;
  var isFromCross = false;
  var currentSubreddit = await reddit.getCurrentSubreddit();
  if (currentSubreddit.name === crossviewSubName) {
    sourceSubName1 = parallelviewSubName
    destinationSubName = crossviewSubName;
    isFromCross = true;
  } else if (currentSubreddit.name === parallelviewSubName) {
    sourceSubName1 = crossviewSubName;
    destinationSubName = parallelviewSubName;
  } else if (currentSubreddit.name === anaglyphSubName) {
    isSwap = false;
    sourceSubName1 = crossviewSubName;
    sourceSubName2 = parallelviewSubName;
    destinationSubName = anaglyphSubName;
  } else {
    throw new Error(`Unhandled subreddit: ${currentSubreddit.name}`);
  }

  // var source1Posts = await reddit.getTopPosts({ //TODO: switch back to this when more mature
  //   subredditName: sourceSubName1,
  //   limit: 100,
  //   timeframe: "week"
  // });  
  
  var source1Posts = await reddit.getNewPosts({
    subredditName: sourceSubName1,
    limit: 100
  });  
  
  var source2Posts = undefined;
  try {
    source2Posts = await reddit.getNewPosts({
      subredditName: sourceSubName2,
      limit: 100
    });
  } catch (error) {
    if(!isSwap) {
      throw error; // only need second source for anaglyph posting
    }
  }

  var destinationPosts = await reddit.getNewPosts({
    subredditName: destinationSubName,
    limit: 1000
  });

  await checkAndProcess(source1Posts, destinationPosts, destinationSubName, sourceSubName1, isSwap, isFromCross);
  if(!isSwap) {
    await checkAndProcess(source2Posts!, destinationPosts, destinationSubName, sourceSubName2, isSwap, isFromCross);
  }

  return c.json<TaskResponse>({ status: "ok" }, 200);
});

async function checkAndProcess(sourcePosts: Listing<Post> , destinationPosts: Listing<Post>, 
  destinationSubName: string, sourceSubName: string, isSwap: boolean, isFromCross: boolean): Promise<void> {
  
  var processedCount = 0;
  for await (var sourcePost of sourcePosts) {
    var postAlreadyConverted = false;
    for await (var destinationPost of destinationPosts) {
      if (sourcePost.authorName === destinationPost.authorName) {
        var titleSimilarity = compareTitleSimilarity(sourcePost.title, destinationPost.title);
        if(titleSimilarity > 0.7) {
          var date1 = chrono.strict.parseDate(sourcePost.title);
          var date2 = chrono.strict.parseDate(destinationPost.title);
          if (date1 !== null && date2 !== null) {
            if (date1 === date2) {
              postAlreadyConverted = true;
              console.log("post already converted based on dates in title: " + sourcePost.title + ", " + destinationPost.title + ", " + date1 + ", " + date2);
            } else {
              console.log("post not yet converted based on dates in title: " + sourcePost.title + ", " + destinationPost.title + ", " + date1 + ", " + date2);
            }
          } else {
            console.log("post already converted: " + sourcePost.title + ", " + destinationPost.title + ", similarity: " + titleSimilarity);
            postAlreadyConverted = true;
            break;
          }
        } else {
          //console.log("post not converted yet: " + sourcePost.title + ", " + destinationPost.title + ", similarity: " + titleSimilarity);
        }
      }
    }
    if (postAlreadyConverted) {
      //console.log("post already converted: " + sourcePost.title);
      continue;
    }

    var gallery = sourcePost.gallery;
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

    if (sourcePost.secureMedia !== undefined) {
      //console.log("skipping video post: " + sourcePost.title);
      continue;
    }
    
    //TODO: read opt out list... but how to even populate this? a wiki? message OP and handle reply?
    if (sourcePost.authorName === undefined || 
      sourcePost.authorName === context.appSlug ||
      sourcePost.score < 0.75) {
        //console.log("skipping post due to author or score: " + sourcePost.title + ", author: " + sourcePost.authorName + ", score: " + sourcePost.score);
        continue;
    }

    var processedRecord = await redis.hGet(sourcePost.id, "processed");
    if (processedRecord === "true") {
      console.log("post already processed: " + sourcePost.title);
      continue;
    }
    
    console.log("time to process: " + sourcePost.title);

    var assets = [];
    for (var galleryItem of compatibleItems) {
      var originalImage = await Image.decode(await (await fetch(galleryItem.url)).arrayBuffer());

      if (isSwap) {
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
        if (isFromCross) {
          canvas.composite(cyanChannel, { x: 0, y: 0, mode: "add" });
          canvas.composite(redChannel, { x: -originalImage.width / 2, y: 0, mode: "add" });
        } else {
          canvas.composite(redChannel, { x: 0, y: 0, mode: "add" });
          canvas.composite(cyanChannel, { x: -originalImage.width / 2, y: 0, mode: "add"  });
        }
      }

      var pngBuffer = await canvas.encodePNG();
      var asset = await media.upload({
        url: 'data:image/png;base64,' + Buffer.from(pngBuffer).toString("base64"),
        type: "image"
      });
      //console.log("asset uploaded for gallery item: " + galleryItem.url);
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
    var selfTextBot = `*I'm an app. I exist to create a bridge between people with different viewing preferences and abilities. Message [KRA2008](https://reddit.com/user/KRA2008) if you have questions or comments about this app.*`
    
    var quotedText = "";
    if(sourcePost.body !== undefined && sourcePost.body.length > 0) {
      quotedText = `they said:\r\n>${sourcePost.body}\r\n\r\n`;
    }
    var bodyText = selfTextStart + quotedText + selfTextEnd + selfTextBot;

    try {
      var conversionPost = await reddit.submitPost({
        subredditName: destinationSubName,
        title: sourcePost.title + " (converted from r/" + sourceSubName + ")",
        kind: "image",
        // @ts-expect-error multiple images supports array but only of one image right now, multiple later supposdely
        imageUrls: assets,
        // @ts-expect-error body text undocumented support
        text: bodyText,
      });
      console.log("post submitted: " + sourcePost.title);
      setTimeout(async () => {
        await reddit.submitComment({
          id: conversionPost.id,
          text: selfTextStart + selfTextEnd + selfTextBot
        });
        await reddit.submitComment({
          id: conversionPost.id,
          text: "Dear u/" + sourcePost.authorName + ",\r\n\r\nI've converted your post in order to create a bridge between people with different viewing preferences and abilities. I used to be able to leave a comment for you on the original post, but Reddit forced me to migrate to Devvit which doesn't allow that. You can reply in the following ways about this and future conversions:\r\n\r\n1. If you want to opt out of future conversions, reply to this comment with \"opt out\" and I will not convert any more of your posts.\r\n2. If you want to allow conversions but have me stop notifying you like this, reply to this comment with \"silence\".\r\n3. If you have questions or comments about this app, message [KRA2008](https://reddit.com/user/KRA2008).\r\n\r\nSincerely,\r\n\r\nKRA2008 and StereomancerApp"
        });
        console.log("comments submitted for post: " + sourcePost.title);
      }, 5000);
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

// NOTE: the approach of responding to people's opt-in comments on their reply won't work because
// Devvit doesn't let you create a post in one sub in response to a comment left in another sub 
// (the installations are scoped to a single sub). Also, the potentially nice thing where the 
// posts are made with the user's account loses the user's context for the same reason (aside from
// the frustration that you can't do "runAs user" before getting approved)
//
// app.post('/internal/triggers/on-comment-create', async (c) => {
//   const input = await c.req.json<OnCommentCreateRequest>();

//   const comment = input.comment;
//   console.log("comment: " + JSON.stringify(comment));

//   reddit.submitPost({
//     //runAs: "USER", //TODO: switch this on once approved
//     subredditName: subreddit2, //TODO: switch origin and dest as needed
//     title: `example post`,
//     text: "This is an example post triggered by a comment creation event. trigger comment sub id: " + comment?.subredditId
//   });

//   return c.json<TriggerResponse>({}, 200);
// });