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

const replyPostKeySuffix = "ReplyPost";
const postCreationLimit = 2;
const permissionRequestLimit = 2;
const titleSimilarityThreshold = 0.7;
const selfTextBot = `*This is an app. It exists to create a bridge between people with different viewing preferences and abilities. Message [KRA2008](https://chat.reddit.com/user/t2_6cu67) if you have questions or comments about this app.*`
const replyPostTitle = "StereomancerApp can convert for you and post it here with your account"

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const app = new Hono();

serve({
  fetch: app.fetch,
  createServer,
  port: getServerPort(),
});

app.post("/internal/toggleFlairToWipe", async (c) => {
  console.log("\r\n\r\n");
  console.log("cleaning up");
  const postsToClean = reddit.getNewPosts({
    subredditName: context.subredditName,
    limit: 1000
  });
  const posts = await postsToClean.all();
  console.log("post count: " + posts.length);
  for await (const post of postsToClean) {
    if (post.authorName === context.appSlug &&
        !post.title.includes("spoiler")) {
      //console.log("found my post, deleting " + post.title)
      await post.delete();
    } else {
      //console.log("found your post, keeping " + post.title);
      //var comments = await (post.comments).all();
      //console.log("comment count: " + comments.length);
      for await (const comment of post.comments) {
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
  console.log("starting run in " + context.subredditName);

  const [otherSub1,otherSub2] = getTheOtherSubs();
  const isInAnaglyph = context.subredditName === anaglyphSubName;

  const thisSubsTopPosts = reddit.getNewPosts({ //TODO: switch to top later
    subredditName: context.subredditName,
    limit: 1000
  });

  const otherSub1TopPosts = reddit.getNewPosts({ //TODO: switch to top later
    subredditName: otherSub1,
    limit: 1000
  });

  const otherSub2TopPosts = reddit.getNewPosts({ //TODO: switch to top later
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



app.post('/api/grantPermission', async (c) => {
  console.log("\r\n\r\n");
  console.log("grant permision request received");
  //console.log("grant permission request received: " + JSON.stringify(c));
  const postId = await c.req.json<string>();
  console.log("permission granted for: " + JSON.stringify(postId));
  const post = await reddit.getPostById(postId as `t3_${string}`);
  const currentUser = await reddit.getCurrentUser();
  if (post.authorName != currentUser?.username) {
    console.log("post author was wrong, can't convert it");
    return error(c);
  }
  if (!await isPostValidForConversion(post)) {
    console.log("post not valid for conversion");
    return error(c);
  }
  await convertAndSubmitPostAsUser(post);

  return c.json({}, 200);
});

app.get('/api/isOptedOut', async (c) => {
  console.log("opt out fetched");
  const currentUserName = await reddit.getCurrentUsername();

  const isOptedOut = await redis.hGet(currentUserName!,"optOut");

  return c.json({isOptedOut:isOptedOut}, 200);
});

app.post('/api/optOut', async (c) => {
  console.log("\r\n\r\n");
  console.log("opting out");
  const currentUserName = await reddit.getCurrentUsername();
  await redis.hSet(currentUserName!, {"optOut": "true"});
  await redis.expire(currentUserName!, optInOutRecordLifespanSeconds);
  console.log("opt out for all future prompts: " + currentUserName);
  return ok(c);
});

app.post('/api/optIn', async (c) => {
  console.log("\r\n\r\n");
  console.log("opting in");
  const currentUserName = await reddit.getCurrentUsername();
  await redis.hDel(currentUserName!,["optOut"]);
  console.log("opt in for future prompts: " + currentUserName);
  return ok(c);
});

app.get('/api/isAutomatic', async (c) => {
  console.log("\r\n\r\n");
  console.log("automatic fetched");
  const currentUserName = await reddit.getCurrentUsername();

  const automaticRecord = await redis.hGet(currentUserName!,"automatic");

  const isAutomatic = automaticRecord !== undefined && automaticRecord;

  console.log(currentUserName + " automatic: " + isAutomatic);
  return c.json({isAutomatic:isAutomatic}, 200);
});

app.post('/api/automaticOn', async (c) => {
  console.log("\r\n\r\n");
  console.log("automatic on called");
  const currentUserName = await reddit.getCurrentUsername();
  await redis.hSet(currentUserName!, {"automatic": "true"});
  await redis.expire(currentUserName!, optInOutRecordLifespanSeconds);
  console.log("automatic on: " + currentUserName);
  return ok(c);
});

app.post('/api/automaticOff', async (c) => {
  console.log("\r\n\r\n");
  console.log("automatic off called");
  const currentUserName = await reddit.getCurrentUsername();
  await redis.hDel(currentUserName!,["automatic"]);
  console.log("automatic off: " + currentUserName);
  return ok(c);
});

app.get('/api/getPosts', async (c) => {
  console.log("\r\n\r\n");
  const posts = await findPostsByUserEligibleForConversion();
  //console.log('posts requested. returning: ' + JSON.stringify(posts));
  return c.json(posts, 200);
});

app.get('/api/getSubs', (c) => {
  console.log("\r\n\r\n");
  const result = [];
  result.push(context.subredditName);
  const others = getTheOtherSubs();
  result.push(others[0]);
  if (context.subredditName == anaglyphSubName) {
    result.push(others[1]);
  }
  return c.json(result, 200);
});

app.post('/internal/on-comment-create', async (c) => {
  console.log("\r\n\r\n")
  const input = await c.req.json<OnCommentCreateRequest>();
  const commentV2 = input.comment;

  console.log("comment received");

  const commentPost = await reddit.getPostById(input.post?.id as `t3_${string}`);
  const comment = await reddit.getCommentById(commentV2!.id as `t1_${string}`);

  if (commentPost.authorName === context.appSlug) {
    console.log("comment author matches");
    if (compareTitleSimilarity(commentPost.title, replyPostTitle) > titleSimilarityThreshold) {
      console.log("post title matches");
      if (comment.body.toLowerCase().includes('yes')) {
        console.log("body matches");

        const [otherSub1,otherSub2] = getTheOtherSubs();
        const sub1PostsByCommenter = reddit.searchPosts({
          subredditName:otherSub1,
          query:"author:" + comment.authorName
        });
        const sub2PostsByCommenter = reddit.searchPosts({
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

    const compatibleItems = getCompatibleGalleryItems(commentPost.gallery);
    console.log("about to try the conversion");
    const swappedImage = await downloadConvertAndUploadImage(compatibleItems.at(0)!.url,context.subredditName===crossviewSubName,false);
    await comment.reply({text:"Here's your swap: " + swappedImage + "\r\n\r\n" + selfTextBot});
  }

  if (commentV2?.body.toLowerCase().includes("!align")) {
    console.log("align command received");
    if (!await isPostValidForConversion(commentPost)) {
      await comment.reply({text:"This doesn't look like something this app can align. Sorry.\r\n\r\n" + selfTextBot});
      return ok(c);
    }

    //const compatibleItems = getCompatibleGalleryItems(commentPost.gallery);
    console.log("about to try to align");
    //const unaligned = await downloadImage(compatibleItems.at(0)!.url);
    
  }

  return ok(c);
});

async function findOrCreateReplyPostInThisSub(): Promise<void> {
  const storedReplyPermalink = await checkForStoredReplyPost(context.subredditName);

  if (storedReplyPermalink === "") {
    const replyPost = await reddit.submitCustomPost({
      subredditName: context.subredditName,
      title: replyPostTitle,
      entry:"default",
      styles: {
        backgroundColor: '#FFFFFFFF',
        backgroundColorDark: '#0B1416FF'
      },
    });
    await redis.hSet(context.subredditName + replyPostKeySuffix,{id:replyPost.id});
  }
}

async function findReplyPostInOtherSub(otherSub:string): Promise<string> {
  const storedReplyPermalink = await checkForStoredReplyPost(otherSub);

  if (storedReplyPermalink === "") {  
    const otherSubReplyPosts = reddit.searchPosts({
      subredditName:otherSub,
      query:"author:" + context.appSlug + " self:yes title:\"" + replyPostTitle + "\""
    });
    let searchedReplyPost = undefined;
    for await (const appPost of otherSubReplyPosts) {
      console.log("post found while seeking reply post in " + otherSub + ": " + appPost.title);
      if (compareTitleSimilarity(appPost.title, replyPostTitle) > titleSimilarityThreshold) {
        searchedReplyPost = appPost;
        console.log("found a reply post in " + otherSub + ", using it.");
        break;
      }
    }
    if (searchedReplyPost === undefined) {
      console.log("couldn't find the reply post in " + otherSub + ". wait for it to be created on the next run or fix it.");
      return "";
    } else {
      console.log("found reply post in " + otherSub + ". saving it: " + searchedReplyPost.id);
      await redis.hSet(otherSub + replyPostKeySuffix,{id:searchedReplyPost.id});

      return searchedReplyPost.permalink;
    }
  } else {
    return storedReplyPermalink;
  }
}

async function checkForStoredReplyPost(sub: string): Promise<string> {
  const replyPostKey = sub + replyPostKeySuffix;
  const thisSubReplyId = await redis.hGet(replyPostKey,"id");
  console.log("stored reply id in " + sub + ": " + thisSubReplyId);
  if(thisSubReplyId !== undefined) {
    const replyPost = await reddit.getPostById(thisSubReplyId as `t3_{string}`);
    if (replyPost !== undefined &&
      replyPost.authorName === context.appSlug) { //aka author is not "[deleted]"
      console.log("post found while seeking reply post in " + sub + ": " + replyPost.title);
      return replyPost.permalink;
    } else {
      console.log("post in redis but not on Reddit, cleaning up");
      await redis.del(replyPostKey);
    }
  }
  console.log("no reply post stored for " + sub);

  return "";
}

async function askForPermission(candidatePosts: Listing<Post>, crossRefSubName: string): Promise<void> {
  const replyPostPermalink = await findReplyPostInOtherSub(crossRefSubName);
  
  if (replyPostPermalink === "") {
    console.log("no reply post found in other sub to link in comments. not going to leave permission comments. try again later.");
    return;
  }

  console.log("making permission requests for: " + context.subredditName + " against " + crossRefSubName);
  let permissionRequestCount = 0;
  for await (const candidatePost of candidatePosts) {

    if (!await isPostValidForConversion(candidatePost)) {
      continue;
    }

    let permissionAlreadyRequested = false;
    let actuallyFoundAComment = false;
    for await (const comment of candidatePost.comments) {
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

    const userOptOut = await redis.hGet(candidatePost.authorName, "optOut");
    if (userOptOut !== null) {
      if (userOptOut === "true") {
        console.log("skipping post due to opt-out: " + candidatePost.title);
        continue;
      }
    }

    console.log("requesting permission: " + candidatePost.title);

    const permissionPrompt = "It looks like your post is being well-received. Would you like to have your post converted and shared with the people over on r/" + crossRefSubName + "? The conversion post will be made with your account so you get all the karma and comments.\r\n\r\nCheck out [this post](" + replyPostPermalink + ") to proceed with the conversion or to opt out of these conversion requests.";

    await withRateLimitRetry(async () => candidatePost.addComment({ text: permissionPrompt + "\r\n\r\n" + selfTextBot }));
    
    permissionRequestCount++;
    if (permissionRequestCount >= permissionRequestLimit) {
      return;
    }
  }
}

async function findAndConvertPermittedPosts(sourceSubName: string, sourcePosts: Listing<Post>, isCrossSource: boolean, isInAnaglyph: boolean):Promise<void> {
  console.log("finding and converting permitted posts from: " + sourceSubName);
  let processedCount = 0;
  for await (const sourcePost of sourcePosts) {

    if (!await isPostValidForConversion(sourcePost)) {
      continue;
    }

    //console.log("checking post for permissions given: " + sourcePost.title);
    let hasPermission = false;
    for await (const comment of sourcePost.comments) {
      //console.log("seeking permission requests for post: " + sourcePost.title);
      if (comment.authorName === context.appSlug &&
        comment.body.includes(context.subredditName)) {
        for await (const reply of comment.replies) {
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
            await redis.hSet(reply.authorName, {"optIn": "true"});
            await redis.hSet(reply.authorName, {"optOut": "false"});
            await redis.expire(reply.authorName, optInOutRecordLifespanSeconds);
            console.log("opt-in for all future posts: " + reply.authorName);
          } else if (reply.body.toLowerCase().includes("opt out")) {
            await redis.hSet(reply.authorName, {"optOut": "true"});
            await redis.hSet(reply.authorName, {"optIn": "false"});
            await redis.expire(reply.authorName, optInOutRecordLifespanSeconds);
            console.log("opt-out for all future posts: " + reply.authorName);
          }
        }
      } else {
        //console.log("skipping comment because not from app: " + comment.body);
      }
    }
    //console.log("checking for opt-in status for user: " + sourcePost.authorName);

    const isUserOptedIn = await redis.hGet(sourcePost.authorName, "optIn");
    if (isUserOptedIn === "true") {
      console.log("user opted in: " + isUserOptedIn);
      hasPermission = hasPermission || isUserOptedIn === "true";
    }

    if(!hasPermission) {
      continue;
    }

    const compatibleItems = getCompatibleGalleryItems(sourcePost.gallery);

    const assets: string[] = [];
    for (const galleryItem of compatibleItems) {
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

    const selfTextStart = `This is a conversion of [this original post](${sourcePost.permalink}) from r/${sourceSubName} by [${sourcePost.authorName}](https://reddit.com/user/${sourcePost.authorName}). `
    const selfTextEnd = `Visit [the original post](${sourcePost.permalink}) for more information or to leave enthusiastic comments for the original poster.\r\n\r\n`
    
    let quotedText = "";
    if(sourcePost.body !== undefined && sourcePost.body.length > 0) {
      quotedText = `they said:\r\n>${sourcePost.body}\r\n\r\n`;
    }
    const bodyText = selfTextStart + quotedText + selfTextEnd + selfTextBot;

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
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("is being created asynchronously and should be updated in the subreddit soon.")) {
        console.log("post submitted: " + sourcePost.title);
      } else {
        console.log("error during submit of " + sourcePost.title + ": " + message);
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
  for await (const crossRefPost of crossRefPosts) {
    //console.log("checking against: " + crossRefPost.title);
    const titleSimilarity = compareTitleSimilarity(targetPost.title, crossRefPost.title);
    if(titleSimilarity > titleSimilarityThreshold) {
      const date1 = chrono.strict.parseDate(targetPost.title);
      const date2 = chrono.strict.parseDate(crossRefPost.title);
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
  const originalImage = await downloadImage(url);

  let canvas;
  if (!isToAnaglyph) {
    canvas = new Image(originalImage.width, originalImage.height);
    canvas.composite(originalImage, { x: -originalImage.width / 2, y: 0 });
    canvas.composite(originalImage, { x: originalImage.width / 2, y: 0 });
  } else {
    canvas = new Image(originalImage.width / 2, originalImage.height);
    const redChannel = originalImage.clone().colorMatrix([
          0.4561,   0.500484,    0.176381, 0, 0,
      -0.0400822, -0.0378246,  -0.0157589, 0, 0,
      -0.0152161, -0.0205971, -0.00546856, 0, 0,
                0,          0,           0, 1, 0
    ]);
    const cyanChannel = originalImage.clone().colorMatrix([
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
  const pngBuffer = await image.encodePNG();
  const asset = await media.upload({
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
  const punctuation = /\p{P}/gu;
  const cleanTitle1 = title1.replace('cross','').replace('parallel','').replace('(OC)','').replace(punctuation, '').toLowerCase();
  const cleanTitle2 = title2.replace('cross','').replace('parallel','').replace('(OC)','').replace(punctuation, '').toLowerCase();
  const cmp = CmpStr.create().setMetric( 'levenshtein' ); // lots of options for metric here - idk
  const result = cmp.test( cleanTitle1, cleanTitle2 );
  return result.match;
}

async function recreateTriggerPost(): Promise<void> {
  const postsToClean = reddit.getNewPosts({
    subredditName: context.subredditName,
    limit: 1000
  });
  for await (const post of postsToClean) {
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
  const compatibleItems = getCompatibleGalleryItems(post.gallery);
    if (compatibleItems.length === 0) {
      console.log("no compatible items found for post: " + post.title);
      return false;
    }
    if (compatibleItems.length > 1) { //TODO: remove when added
      console.log("Devvit doesn't allow gallery uploads yet: " + post.title);
      return false;
    }

    if (post.secureMedia !== undefined) {
      console.log("skipping video post: " + post.title);
      return false;
    }

    if (post.authorName === undefined ||
      post.authorName === context.appSlug) {
      return false;
    }

    if (post.score < 0.75) {
      console.log("skipping post due to low score: " + post.title);
      return false;
    }

    if (Date.now() - post.createdAt.getTime() < postAgeMinimumHours * 60 * 60 * 1000) {
      console.log("skipping post due to age: " + post.title);
      return false;
    }

    const wasProcessed = await redis.hGet(post.id, "processed");
    if (wasProcessed === "true") {
      console.log("post already processed: " + post.title);
      return false;
    }

    const otherPostsByAuthorInSub = reddit.searchPosts({
      subredditName:context.subredditName,
      query: 'author:' + post.authorName
    });
    if (await doesPostHaveDuplicatesByTitle(post, otherPostsByAuthorInSub)) {
      console.log("post already converted by OP: " + post.title);
      return false;
    }

    return true;
}

function getCompatibleGalleryItems(gallery: GalleryMedia[]): GalleryMedia[] {    
  const compatibleItems: GalleryMedia[] = [];
  for (const galleryItem of gallery) {
    if (galleryItem.url.includes(".jpeg") || 
        galleryItem.url.includes(".jpg") ||
        galleryItem.url.includes(".png")) {
      compatibleItems.push(galleryItem);
      console.log("compatible item found: " + galleryItem.url);
    }
  }
  return compatibleItems;
}

function getTheOtherSubs(): [string,string] {
  if (context.subredditName === crossviewSubName) {
    return [parallelviewSubName,anaglyphSubName];
  } else if (context.subredditName === parallelviewSubName) {
    return [crossviewSubName,anaglyphSubName];
  } else if (context.subredditName === anaglyphSubName) {
    return [crossviewSubName,parallelviewSubName];
  } else {
    throw new Error(`Unhandled subreddit: ${context.subredditName}`);
  }
}

async function findPostsByUserEligibleForConversion(): Promise<Post[]> {
  const currentUser = await reddit.getCurrentUser();
  //console.log("current user: " + JSON.stringify(currentUser));
  const [otherSub1,otherSub2] = getTheOtherSubs();

  const sub1Posts = reddit.searchPosts({
    subredditName:otherSub1,
    query:"author:" + currentUser?.username
  });

  const toConvert: Post[] = [];
  for await (const candidate of sub1Posts) {
    if (await isPostValidForConversion(candidate)) {
      toConvert.push(candidate);
    }
  }

  if (context.subredditName == anaglyphSubName) {
    const sub2Posts = reddit.searchPosts({
      subredditName:otherSub2,
      query:"author:" + currentUser?.username
    });  
    
    for await (const candidate of sub2Posts) {
      if (await isPostValidForConversion(candidate)) {
        toConvert.push(candidate);
      }
    }
  }

  return toConvert;
}

async function findAndConvertPostsByUserAsUser(otherSubName:string, posts:Listing<Post>): Promise<void> {
  console.log("converting posts by user as user");
  for await (const postToConvert of posts) {
    if (!await isPostValidForConversion(postToConvert)) {
      //console.log("post not suitable for conversion: " + postToConvert.title);
      continue;
    }
    console.log("found suitable post: " + postToConvert.title);
    const compatibleItems = getCompatibleGalleryItems(postToConvert.gallery);
    const assets: string[] = [];
    for (const galleryItem of compatibleItems) {
      assets.push(await downloadConvertAndUploadImage(galleryItem.url, otherSubName === crossviewSubName, context.subredditName === anaglyphSubName));
      //console.log("asset uploaded for gallery item: " + galleryItem.url);
    }
    try {
      await withRateLimitRetry(async () => 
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
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.includes("is being created asynchronously and should be updated in the subreddit soon.")) {
        console.log("post submitted as user: " + postToConvert.title);
      } else {
        console.log("error during submit as user of " + postToConvert.title + ": " + message);
        continue;
      }
    }
  }
}

async function convertAndSubmitPostAsUser(post:Post): Promise<void> {
  const compatibleItems = getCompatibleGalleryItems(post.gallery);
  const assets: string[] = [];
  for (const galleryItem of compatibleItems) {
    assets.push(await downloadConvertAndUploadImage(galleryItem.url, post.subredditName === crossviewSubName, context.subredditName === anaglyphSubName));
    console.log("asset uploaded for gallery item: " + galleryItem.url);
  }

  try {
    await withRateLimitRetry(async () => 
      await reddit.submitPost({
        runAs:"USER",
        subredditName: context.subredditName,
        title: post.title,
        kind: "image",
        imageUrls: assets,
        // @ts-expect-error not clear why needed - body text undocumented support?
        text: post.body
      })
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("is being created asynchronously and should be updated in the subreddit soon.")) {
      console.log("post submitted as user: " + post.title);
    } else {
      console.log("error during submit as user of " + post.title + ": " + message);
    }
  }
}

function ok(c:Context): Response {
  return c.json<TriggerResponse>({}, 200);
}

function error(c:Context): Response {
  return c.json<TriggerResponse>({}, 500);
}

app.post("/internal/onAppInstall", (c) => {
  console.log("\r\n\r\napp installed!")
  return ok(c);
});

app.post("/internal/onAppUpgrade", (c) => {
  console.log("\r\n\r\napp upgraded!")
  return ok(c);
});


app.post('/api/whatever', (c) => {
  console.log("\r\n\r\ncustom post thing fired")
  return ok(c);
});