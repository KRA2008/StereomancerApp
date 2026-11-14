import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { createServer, getServerPort } from '@devvit/web/server';
import type { TaskRequest, TaskResponse } from "@devvit/web/server";
import { context, reddit } from '@devvit/web/server';
import type {
  OnCommentCreateRequest,
  TriggerResponse,
} from '@devvit/web/shared';

// Root app for all HTTP endpoints served by the Devvit Web server bundle.
const app = new Hono();

const crossviewSubName = "stereomancerapp_dev";
const parallelviewSubName = "h84fs78FSDh83fsH87sf7";
const anaglyphSubName = "later"

// Mount public API router (template placeholder).
//app.route('/api', api);

// Start Node server with Devvit-provided server factory and assigned port.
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
  }

  var originPosts = await reddit.getTopPosts({
    subredditName: originSubName,
    limit: 100,
    timeframe: "week"
  });

  var destinationPosts = await reddit.getNewPosts({
    subredditName: destinationSubName,
    limit: 100
  });

  console.log("originPosts count: " + (await originPosts.all()).length);
  console.log("destinationPosts count: " + (await destinationPosts.all()).length);

  for await (var originPost of originPosts) {
    var skipPost = false;
    for await (var destinationPost of destinationPosts) {
      if (originPost.title === destinationPost.title) { //TODO: title similarity comparison, maybe also image, maybe scope to user only, etc
        skipPost = true;
        break;
      }
    }
    if (skipPost) {
      continue;
    }
    for await (var comment of originPost.comments) {
      if (comment.authorName === context.appSlug) {
        skipPost = true;
        break;
      }
    }
    if (!skipPost) {
      
    }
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