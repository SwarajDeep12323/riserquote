// On a free plan the main site sleeps when idle. Wake it while this page is read, so "Try it free" opens quickly.
const main = "https://riserquote.onrender.com";
if (location.origin !== main && location.hostname.endsWith(".onrender.com")) fetch(`${main}/healthz`, { mode: "no-cors" }).catch(() => {});
