import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { createServer, getServerPort } from '@devvit/web/server';
import type { TaskResponse } from "@devvit/web/server";
import { reddit, context, media } from '@devvit/web/server';
import { redis } from '@devvit/redis';
import { Image } from 'imagescript';

const crossviewSubName = "stereomancerapp_dev";
const parallelviewSubName = "h84fs78FSDh83fsH87sf7";
const anaglyphSubName = "later"

//const processedRecordLifespanSeconds = 180 * 24 * 60 * 60; //TODO: long remember time in prod
const processedRecordLifespanSeconds = 60 * 60;

const app = new Hono();

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
});

app.post("/internal/scheduler/regular-interval-task-example", async (c) => {
  console.log("\r\n\r\n");
  console.log(`Handle event for cron example at ${new Date().toISOString()}!`);

  var originSubName = "";
  var destinationSubName = "";
  var currentSubreddit = await reddit.getCurrentSubreddit();
  if (currentSubreddit.name === crossviewSubName) {
    originSubName = crossviewSubName;
    destinationSubName = parallelviewSubName;
  } else if (currentSubreddit.name === parallelviewSubName) {
    originSubName = parallelviewSubName;
    destinationSubName = crossviewSubName;
  } else if (currentSubreddit.name === anaglyphSubName) {
    //TODO: double origin and single destination
  } else {
    throw new Error(`Unhandled subreddit: ${currentSubreddit.name}`);
  }

  // var sourcePosts = await reddit.getTopPosts({ //TODO: switch back to this when more mature
  //   subredditName: originSubName,
  //   limit: 100,
  //   timeframe: "week"
  // });  
  
  var sourcePosts = await reddit.getNewPosts({
    subredditName: originSubName,
    limit: 100
  });

  var destinationPosts = await reddit.getNewPosts({
    subredditName: destinationSubName,
    limit: 1000
  });

  console.log("sourcePosts count: " + (await sourcePosts.all()).length);
  console.log("destinationPosts count: " + (await destinationPosts.all()).length);

  for await (var sourcePost of sourcePosts) {

    var postAlreadyConverted = false;
    for await (var destinationPost of destinationPosts) {
      if (sourcePost.title === destinationPost.title) { //TODO: title similarity comparison, maybe also image, maybe scope to user only, etc
        postAlreadyConverted = true;
        break;
      }
    }
    if (postAlreadyConverted) {
      console.log("post already converted: " + sourcePost.title);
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
    if (compatibleItems.length === 0) {
      console.log("no compatible items found for post: " + sourcePost.title);
      continue;
    }
    if (compatibleItems.length > 1) { //TODO: remove when added
      console.log("Devvit doesn't allow gallery uploads yet: " + sourcePost.title);
      continue;
    }

    if (sourcePost.secureMedia !== undefined) {
      console.log("skipping video post: " + sourcePost.title);
      continue;
    }
    
    //TODO: read opt out list... but how to even populate this? a wiki? message OP and handle reply?
    if (sourcePost.authorName === undefined || 
      sourcePost.authorName === context.appSlug ||
      sourcePost.score < 0.75) {
        console.log("skipping post due to author or score: " + sourcePost.title + ", author: " + sourcePost.authorName + ", score: " + sourcePost.score);
        continue;
    }

    var processedRecord = await redis.hGet(sourcePost.id, "processed");
    if (processedRecord === "true") {
      console.log("post already processed: " + sourcePost.title);
      continue;
    }

    console.log("time to process! " + JSON.stringify(sourcePost));

    //TODO: add uploading of galleries once it's added to Devvit
    // var convertedItems = [];
    // for (var galleryItem of compatibleItems) {
    //   var image = await Image.decode(await (await fetch(galleryItem.url)).arrayBuffer());
    //   convertedItems.push(image);
    // }

    var convertedImage = await Image.decode(await (await fetch(compatibleItems[0]!.url)).arrayBuffer());
    var pngBuffer = await convertedImage.encodePNG();
    var asset = await media.upload({
      url: 'data:image/png;base64,' + Buffer.from(pngBuffer).toString("base64"),
      type: "image"
    });

    await reddit.submitPost({
      subredditName: destinationSubName,
      title: sourcePost.title + " CONVERTED!!!!!1",
      kind: "image",
      imageUrls: [asset.mediaUrl]
      //text: sourcePost.body,
      //gallery: convertedItems
    });

    // await redis.hSet(sourcePost.id, {"processed": "true"}); //TODO: turn this back on later on in testing
    // await redis.expire(sourcePost.id, processedRecordLifespanSeconds);
  }

  // await reddit.submitPost({
  //   subredditName: "stereomancerapp_dev",
  //   title: `example post`,
  //   text: "search results count: " + currentSearchResults.all.length
  // });

  // Handle the event here
  return c.json<TaskResponse>({ status: "ok" }, 200);
}); 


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