import { createApp } from 'vue';
// @ts-expect-error Vue single-file components are resolved by the build tool.
import App from './App.vue';

createApp(App).mount('#app');



// document.getElementById('yesButton').addEventListener('click', async (e) => {
//     //console.log("button was pressed, callback executing");
//     e.preventDefault(); // Stops native browser navigation i guess?

//     var response = await fetch('/api/permission', {
//         method: 'POST',
//         headers: { 'Content-Type': 'application/json' }
//     });

//     var result = await response.json();
//     console.log(result);
// });