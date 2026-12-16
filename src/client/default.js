// var currentSub = await fetch('/api/getSubs', {
//     method: 'GET'
// }).then(response => {
//     var introMessage = "StereomancerApp can convert your posts for you from " + response[1];
//     if (response[2] !== undefined) {
//         introMessage += " and " + response[2];
//     }
//     introMessage += " to make them compatible with " + response[0] + "and then post them using your account. Tap a button below to allow this or tap the opt-out button to stop all future permission requests.";
    
//     document.getElementById('introMessage').textContent = introMessage;
// });

//floopflop

window.addEventListener('DOMContentLoaded', async () => {
    const subsFetch = await fetch('/api/getSubs', {
        method: 'GET'
    });
    const subs = await subsFetch.json();
    let introMessage = "StereomancerApp can convert your posts from r/" + subs[1];
    if (subs[2] !== undefined) {
        introMessage += " and r/" + subs[2];
    }
    introMessage += " for you to make them viewable by people who prefer r/" + subs[0] + " and then post them for you with <em>your</em> account. Tap a \"Convert\" button below to convert a post or tap the opt-out button to stop all future permission requests.";
    document.getElementById('introMessage').textContent = introMessage;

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
        c2.textContent = post.title;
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
            }
        }, {once: true});
        let c3 = document.createElement('td');
        c3.appendChild(button);
        row.appendChild(c1);
        row.appendChild(c2);
        row.appendChild(c3);
        table.appendChild(row);
    }
    
    document.getElementById('optOutButton').addEventListener('click', async (e) => {
        var response = await fetch('/api/optOut', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });

        var result = await response.json();
        console.log(result);
    });    
    
    document.getElementById('optInButton').addEventListener('click', async (e) => {
        var response = await fetch('/api/optIn', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' }
        });

        var result = await response.json();
        console.log(result);
    });
});



