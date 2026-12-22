// var currentSub = await fetch('/api/getSubs', {
//     method: 'GET'
// }).then(response => {
//     var introMessage = "StereomancerApp can convert your posts for you from " + response[1];
//     if (response[2] !== undefined) {
//         introMessage += " and " + response[2];
//     }
//     introMessage += " to make them compatible with " + response[0] + "and then post them using your account. Tap a button below to allow this or tap the opt-out button to stop all future permission requests.";
    
//     document.getElementById('introMessage').innerHTML = introMessage;
// });

//floopflop

window.addEventListener('DOMContentLoaded', async () => {
    const subsFetch = await fetch('/api/getSubs', {
        method: 'GET'
    });
    const subs = await subsFetch.json();
    let introMessage = "StereomancerApp can convert your posts for you to make them viewable by people who prefer r/" + subs[0] + ", and then post them here for you <strong>with your account</strong>. Tap a \"Convert\" button to convert a post. The post will look just like you made it and you will receive all the karma and comments it generates. Please note: the Reddit developer platform (Devvit) requires explicit permission every time for a post to be made by StereomancerBot using your account.";
    document.getElementById('introMessage').innerHTML = introMessage;

    const table = document.getElementById('postsTable');
    const postsFetch = await fetch('/api/getPosts', {
        method: 'GET'
    });
    const posts = await postsFetch.json();
    for (let ii = 0; ii < posts.length; ii++) {
        let post = posts[ii];
        let row = document.createElement('tr');
        let c1 = document.createElement('td');
        c1.textContent = "r/" + post.subredditName;
        let c2 = document.createElement('td');
        c2.textContent = new Date(post.createdAt).toLocaleDateString("en-US");
        let c3 = document.createElement('td');
        c3.textContent = post.title;
        let button = document.createElement('button');
        button.textContent = "Convert";
        console.log("post id at create: " + post.id);
        button.addEventListener('click', async () => {
            button.textContent = "Working..."
            var response = await fetch('/api/grantPermission', {
                method: 'POST',
                body: JSON.stringify(post.id)
            });
            if (response.ok) {
                button.textContent = "Done"
            } else {
                button.textContent = "Error"
            }
        }, {once: true});
        let c4 = document.createElement('td');
        c4.appendChild(button);
        row.appendChild(c1);
        row.appendChild(c2);
        row.appendChild(c3);
        row.appendChild(c4);
        table.appendChild(row);
    }

    await getAutomaticStatus();

    await getSilenceStatus();

    document.getElementById('loadingMessageDiv').setAttribute("hidden","");
    document.getElementById('permissionDiv').removeAttribute("hidden");
});

async function getSilenceStatus() {
    const silenceStatusFetch = await fetch('/api/isOptedOut', {
        method: 'GET'
    });
    const silenceStatus = await silenceStatusFetch.json();
    const silenceButton = document.getElementById('silenceButton');
    silenceButton.innerText = silenceStatus.isOptedOut ? 'Opt IN to permission requests' : 'Opt OUT of permission requests';
    if (silenceStatus.isOptedOut) {
        silenceButton.addEventListener('click', async() => {
            var response = await fetch('/api/optIn', {
                method: 'POST'
            });

            var result = await response.json();
            console.log("opt in response:" + result);

            await getSilenceStatus();
        }, {once: true});
    } else {        
        silenceButton.addEventListener('click', async() => {
            var response = await fetch('/api/optOut', {
                method: 'POST'
            });

            var result = await response.json();
            console.log("opt out response:" + result);

            await getSilenceStatus();
        }, {once: true});
    }
}

async function getAutomaticStatus() {
    const automaticStatusFetch = await fetch('/api/isAutomatic', {
        method: 'GET'
    });
    const automaticStatus = await automaticStatusFetch.json();
    const automaticButton = document.getElementById('autoConvertButton');
    automaticButton.innerText = (!automaticStatus.isAutomatic) ? 'Opt IN to automatic conversion' : 'Opt OUT of automatic conversion';
    if (!automaticStatus.isAutomatic) {
        automaticButton.addEventListener('click', async() => {
            var response = await fetch('/api/automaticOn', {
                method: 'POST'
            });

            var result = await response.json();
            console.log("automatic on response:" + result);

            await getAutomaticStatus();
        }, {once: true});
    } else {        
        automaticButton.addEventListener('click', async() => {
            var response = await fetch('/api/automaticOff', {
                method: 'POST'
            });

            var result = await response.json();
            console.log("automatic off response:" + result);

            await getAutomaticStatus();
        }, {once: true});
    }
}



