//console.log("the js actually loaded");
var yesButton = document.getElementById('yesButton');
//console.log("button: " + yesButton);
yesButton.addEventListener('click', async (e) => {
    //console.log("button was pressed, callback executing");
    e.preventDefault(); // Stops native browser navigation i guess?

    var response = await fetch('/api/permission', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
    });

    var result = await response.json();
    console.log(result);
});